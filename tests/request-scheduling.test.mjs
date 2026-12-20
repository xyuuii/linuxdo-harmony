import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const compiler = [process.env.DEVECO_TYPESCRIPT_PATH,
  '/Applications/DevEco-Studio.app/Contents/tools/hvigor/hvigor/node_modules/typescript/lib/typescript.js',
  '/Applications/DevEco-Studio.app/Contents/tools/arktsdoc/node_modules/typescript/lib/typescript.js'
].find(path => path && existsSync(path));
assert.ok(compiler, 'DevEco SDK TypeScript is required.');
const ts = createRequire(import.meta.url)(compiler);
const source = readFileSync(new URL('../app/entry/src/main/ets/services/ForumApi.ets', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source.replace(/^import [\s\S]*?;\r?\n/gm, ''), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const turn = () => new Promise(resolve => setImmediate(resolve));
const latest = '/latest.json?page=0';
const session = '/session/current.json';
const categories = id => JSON.stringify({ category_list: { categories: [{ id, name: 'fixture' }] } });

// The production queue, cancellation and generation checks run against a virtual
// clock. Transport dispatch, rather than a real server round trip, is measured.
function runtime() {
  let now = 100000;
  let nextId = 0;
  const timers = new Map();
  const calls = [];
  const module = { exports: {} };
  const boundaries = {
    Date: { now: () => now },
    setTimeout: (callback, delay) => { const id = ++nextId; timers.set(id, { at: now + delay, callback }); return id; },
    clearTimeout: id => timers.delete(id),
    safeForumUrl: path => 'https://linux.do' + path,
    http: { RequestMethod: { GET: 'GET', POST: 'POST' } },
    categoryFromWire: value => value, decodeObject: JSON.parse
  };
  new Function('module', 'exports', ...Object.keys(boundaries), compiled)(module, module.exports, ...Object.values(boundaries));
  const { ForumApi, RequestCancellation, ForumErrorKind } = module.exports;
  const api = new ForumApi();
  api.setBrowserTransportEnabled(true);
  api.registerBrowserTransport(async request => {
    calls.push([request.path, now - 100000]);
    return { status: 200, headers: {}, body: request.path.startsWith('/categories') ? categories(1) : '{}' };
  });
  async function advance(ms) {
    const until = now + ms;
    await turn();
    while (timers.size) {
      const [id, timer] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (timer.at > until) break;
      timers.delete(id);
      now = timer.at;
      timer.callback();
      await turn();
    }
    now = until;
  }
  return { api, calls, timers, advance, token: () => new RequestCancellation(),
    cancelled: error => error.kind === ForumErrorKind.Cancelled };
}

test('simultaneous cold startup prioritizes the first home feed, then session before warmups', async () => {
  for (const feed of [latest, '/top.json?page=0&period=weekly', '/unread.json?page=0&category=3']) {
    const { api, calls, advance } = runtime();
    const results = [api.get(session), api.get(feed), api.get('/emojis.json')];
    await advance(2000);
    await Promise.all(results);
    assert.deepEqual(calls, [[feed, 0], [session, 1000], ['/emojis.json', 2000]]);
  }
});

test('session alone is not held for a home request; normal account refresh and writes preserve arrival order', async () => {
  const { api, calls, advance } = runtime();
  const first = api.get(session);
  await advance(0);
  await first;
  const rest = [api.get(session), api.request({ method: 'POST', path: '/fixture' }), api.get(latest)];
  await advance(3000);
  await Promise.all(rest);
  assert.deepEqual(calls, [[session, 0], [session, 1000], ['/fixture', 2000], [latest, 3000]]);
});

test('three abandoned filters do not consume three future seconds or leave a burst', async () => {
  const { api, calls, token, advance, cancelled, timers } = runtime();
  const tokens = [token(), token(), token()];
  const first = api.get(latest);
  const old = tokens.map((item, index) => assert.rejects(api.get('/old/' + index, item), cancelled));
  const wanted = api.get('/hot.json?page=0');
  await advance(100);
  tokens.forEach(item => item.cancel());
  const next = api.get('/top.json?page=0');
  await advance(899);
  assert.deepEqual(calls, [[latest, 0]]);
  await advance(1001);
  assert.deepEqual(calls, [[latest, 0], ['/hot.json?page=0', 1000], ['/top.json?page=0', 2000]]);
  await Promise.all([first, ...old, wanted, next]);
  assert.equal(timers.size, 0);
});

test('owner reset drops an entire queued startup before any dispatch', async () => {
  const { api, calls, advance, cancelled, timers } = runtime();
  const reads = [assert.rejects(api.get(session), cancelled), assert.rejects(api.get(latest), cancelled)];
  api.resetSessionContext();
  await Promise.all(reads);
  assert.equal(timers.size, 0);
  await advance(3000);
  assert.deepEqual(calls, []);
});

test('feed, search and taxonomy consumers share one category request; cancellation stays local', async () => {
  const { api, calls, advance, token, cancelled } = runtime();
  const search = token();
  const sheet = token();
  const a = api.fetchCategories(false, search);
  const b = api.fetchCategories(false, sheet);
  const c = api.fetchCategories();
  search.cancel();
  await assert.rejects(a, cancelled);
  await advance(3000);
  assert.equal((await b)[0].id, 1);
  assert.equal((await c)[0].id, 1);
  assert.equal(calls.length, 1);
  await assert.rejects(api.fetchCategories(false, search), cancelled);
  assert.equal(sheet.handlers.size, 0);
});

test('dropping the last category reader cancels transport and a subsequent reader starts cleanly', async () => {
  const { api, calls, token, advance, cancelled } = runtime();
  const first = api.get(latest);
  const reader = token();
  const abandoned = assert.rejects(api.fetchCategories(false, reader), cancelled);
  reader.cancel();
  await abandoned;
  await advance(500);
  assert.deepEqual(api.cachedCategories(), []);
  const fresh = api.fetchCategories();
  await advance(500);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1], 1000);
  await Promise.all([first, fresh]);
});

test('a late ordinary response cannot replace a newer forced category refresh', async () => {
  const { api, token } = runtime();
  const complete = [];
  api.get = () => new Promise(resolve => complete.push(resolve));
  const ordinary = api.fetchCategories();
  const refresh = api.fetchCategories(true, token());
  assert.equal(complete.length, 2);
  complete[1](categories(2));
  assert.equal((await refresh)[0].id, 2);
  complete[0](categories(1));
  assert.equal((await ordinary)[0].id, 1);
  assert.equal(api.cachedCategories()[0].id, 2);
});

test('browser recovery does not consume queued slots or dispatch all waiting requests at once', async () => {
  const { api, calls, advance, token } = runtime();
  let complete;
  api.registerBrowserRecovery(() => new Promise(resolve => { complete = resolve; }));
  const restoring = api.recoverReadSession(token());
  const waiting = [api.get(latest), api.get('/emojis.json'), api.request({ method: 'POST', path: '/fixture' })];
  await advance(3200);
  assert.deepEqual(calls, []);
  complete(true);
  assert.equal(await restoring, true);
  await advance(2000);
  assert.deepEqual(calls, [[latest, 3200], ['/emojis.json', 4200], ['/fixture', 5200]]);
  await Promise.all(waiting);
});

test('recovery between slot grant and dispatch preserves FIFO and spacing for cold startup', async () => {
  const { api, calls, advance, token } = runtime();
  let complete;
  api.registerBrowserRecovery(() => new Promise(resolve => { complete = resolve; }));
  const feed = api.get(latest);
  const restoring = api.recoverReadSession(token());
  const currentUser = api.get(session);
  await advance(3200);
  assert.deepEqual(calls, []);
  complete(true);
  await restoring;
  await advance(999);
  assert.deepEqual(calls, [[latest, 3200]]);
  await advance(1);
  await Promise.all([feed, currentUser]);
  assert.deepEqual(calls, [[latest, 3200], [session, 4200]]);
});

test('cancelling a reserved reader during recovery releases its slot without delaying the next account check', async () => {
  const { api, calls, advance, token, cancelled, timers } = runtime();
  let complete;
  api.registerBrowserRecovery(() => new Promise(resolve => { complete = resolve; }));
  const reader = token();
  const dropped = assert.rejects(api.get(latest, reader), cancelled);
  const restoring = api.recoverReadSession(token());
  const currentUser = api.get(session);
  await advance(100);
  reader.cancel();
  await dropped;
  complete(true);
  await restoring;
  await advance(0);
  await currentUser;
  assert.deepEqual(calls, [[session, 100]]);
  assert.equal(timers.size, 0);
});

test('one visible action can pass a group of speculative reads only once', async () => {
  const { api, calls, advance, timers } = runtime();
  const work = [api.get(latest), api.fetchCategories(false, undefined, true),
    api.get('/new.json?page=0', undefined, { prefetch: true }),
    api.get('/hot.json?page=0', undefined, { prefetch: true })];
  const readers = Array.from({ length: 8 }, (_, i) => '/reader-' + i);
  for (const name of readers) work.push(api.get(name, undefined, { interactive: true }));
  await advance(12000);
  await Promise.all(work);
  assert.deepEqual(calls.map(c => c[0]), [latest, readers[0], '/categories.json?include_subcategories=true',
    '/new.json?page=0', '/hot.json?page=0', ...readers.slice(1)]);
  assert.deepEqual(calls.map(c => c[1]), calls.map((_, i) => i * 1000));
  assert.equal(timers.size, 0);
});

test('writes, sessions and ordinary reads stay in place even between speculative and interactive work', async () => {
  for (const [path, method] of [['/put', 'PUT'], ['/post', 'POST'], [session, 'GET'], ['/session/csrf.json', 'GET'],
    ['/ordinary', 'GET']]) {
    const { api, calls, advance } = runtime();
    const jobs = [api.get(latest), api.get('/warm', undefined, { prefetch: true }),
      api.request({ method, path, priority: method === 'GET' ? undefined : { prefetch: true } }),
      api.get('/reader', undefined, { interactive: true })];
    await advance(3000); await Promise.all(jobs);
    assert.deepEqual(calls, [[latest, 0], ['/warm', 1000], [path, 2000], ['/reader', 3000]]);
  }
});

test('joining a category backfill from a visible page prevents deferral without a second request', async () => {
  const { api, advance, calls } = runtime();
  const jobs = [api.get(latest), api.fetchCategories(false, undefined, true),
    api.get('/reader', undefined, { interactive: true })];
  await advance(100);
  jobs.push(api.fetchCategories());
  await advance(1900); await Promise.all(jobs);
  assert.deepEqual(calls, [[latest, 0], ['/categories.json?include_subcategories=true', 1000], ['/reader', 2000]]);
});

test('a cancelled click does not consume a grant or the opportunity to yield', async () => {
  const { api, calls, advance, cancelled, token } = runtime();
  const stale = token();
  const jobs = [api.get(latest), api.get('/optional', undefined, { prefetch: true }),
    assert.rejects(api.get('/stale', stale, { interactive: true }), cancelled)];
  await advance(100); stale.cancel();
  jobs.push(api.get('/visible', undefined, { interactive: true }));
  await advance(1900); await Promise.all(jobs);
  assert.deepEqual(calls, [[latest, 0], ['/visible', 1000], ['/optional', 2000]]);
});

test('going into the background before a grant disables foreground preference', async () => {
  const { api, calls, advance } = runtime();
  const jobs = [api.get(latest), api.get('/optional', undefined, { prefetch: true }),
    api.get('/reader', undefined, { interactive: true })];
  await advance(200); api.setForeground(false);
  await advance(1800); await Promise.all(jobs);
  assert.deepEqual(calls, [[latest, 0], ['/optional', 1000], ['/reader', 2000]]);
});

test('session replacement drops queued reads without erasing the previous transport interval', async () => {
  const { api, calls, advance, cancelled } = runtime();
  const first = api.get(latest);
  const old = assert.rejects(api.get('/old', undefined, { prefetch: true }), cancelled);
  await advance(100);
  api.resetSessionContext();
  const fresh = api.get('/new-session');
  await advance(899);
  assert.deepEqual(calls, [[latest, 0]]);
  await advance(1); await Promise.all([first, old, fresh]);
  assert.deepEqual(calls, [[latest, 0], ['/new-session', 1000]]);
});

test('a plain 503 read explains service availability without weakening verification or write uncertainty', () => {
  const { api } = runtime();
  const response = { status: 503, body: '{}', headers: {} };
  assert.throws(() => api.checkResponse(response, false), error =>
    error.kind === 'rejected' && error.status === 503 && /暂时不可用/.test(error.message));
  assert.throws(() => api.checkResponse(response, true), error =>
    error.kind === 'unknown_result' && /结果未确认/.test(error.message));
  assert.throws(() => api.checkResponse({ ...response, headers: { 'cf-mitigated': 'challenge' } }, false),
    error => error.kind === 'verification_required');
});
