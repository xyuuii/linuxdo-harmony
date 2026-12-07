import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const compiler = [process.env.DEVECO_TYPESCRIPT_PATH,
  '/Applications/DevEco-Studio.app/Contents/tools/hvigor/hvigor/node_modules/typescript/lib/typescript.js',
  '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript/lib/typescript.js'
].find(value => value && existsSync(value));
assert.ok(compiler);
const ts = require(compiler);
const source = name => readFileSync(new URL(`../app/entry/src/main/ets/${name}.ets`, import.meta.url), 'utf8');
function load(value, bindings = {}) {
  const production = ts.transpileModule(value.replace(/^import [\s\S]*? from [^;]+;\n/gm, '')
    .replace(/^@ObservedV2$/gm, '').replace(/@(Local|Param|Event|Trace) /g, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const module = { exports: {} };
  new Function('module', 'exports', ...Object.keys(bindings), production)
    (module, module.exports, ...Object.values(bindings));
  return module.exports;
}
class RequestCancellation {
  isCancelled = false;
  handlers = new Set();
  onCancel(fn) { if (this.isCancelled) fn(); else this.handlers.add(fn); }
  offCancel(fn) { this.handlers.delete(fn); }
  cancel() { this.isCancelled = true; for (const fn of this.handlers) fn(); }
}

const bootstrap = 'https://cloudflare-dns.com/dns-query';
const google = 'https://dns.google/dns-query';
const quad9 = 'https://dns.quad9.net/dns-query';
const edge = 'https://edge.1molchuan.top/linuxdo';
const community = 'https://i4cm5lqxfu.cloudflare-gateway.com/dns-query';
const presets = [bootstrap, google, quad9, edge, community];
const resolveWith = (endpoint, status = 'reachable') => {
  const best = { endpoint, status, elapsedMs: 42 };
  return { best, attempts: [best] };
};
const settle = () => new Promise(resolve => setImmediate(resolve));
function automaticRuntime(respond) {
  const calls = [], destroyed = [];
  let now = 0;
  const funcs = load(source('services/AutomaticDns'), { RequestCancellation, Date: { now: () => now }, http: {
    RequestMethod: { GET: 'GET', HEAD: 'HEAD', POST: 'POST' }, HttpDataType: { STRING: 'string', ARRAY_BUFFER: 'arraybuffer' },
    createHttp() {
      const id = calls.length;
      return { request: async (url, options) => {
        calls.push({ url, options });
        return respond(url, options);
      }, destroy: () => { destroyed.push(id); } };
    }
  } });
  return { ...funcs, calls, destroyed, time: elapsedMs => { now = elapsedMs; } };
}

function settingsRuntime(persisted = new Map(), selectAutomaticDoh = async () => resolveWith(quad9)) {
  const staged = new Map(persisted);
  let failSave = false;
  const store = {
    getSync: (key, fallback) => staged.has(key) ? staged.get(key) : fallback,
    putSync: (key, value) => { staged.set(key, value); },
    flushSync: () => {
      if (failSave) throw Error('fixture disk error');
      for (const [key, value] of staged) persisted.set(key, value);
    }
  };
  const events = [];
  const forumApi = { dnsEndpoint: '' };
  const settings = load(source('services/DnsSettings'), {
    forumApi, url: { URL }, preferences: { getPreferencesSync: () => store },
    RequestCancellation, selectAutomaticDoh, BOOTSTRAP_DOH: bootstrap,
    trustedAutomaticDoh: automaticRuntime(() => {}).trustedAutomaticDoh,
    CONNECTION_PROBE_DOH: 'https://dns.alidns.com/dns-query',
    webview: { SecureDnsMode: { OFF: 0, SECURE_ONLY: 2 }, WebviewController: {
      initializeWebEngine: () => events.push('init'), setHttpDns: (mode, endpoint) => events.push([mode, endpoint])
    } }
  });
  return { ...settings, forumApi, events, persisted, staged, failWrites: fail => { failSave = fail; } };
}

test('saved HTTPS resolvers survive restart, system DNS can be restored, and invalid input never changes either transport', () => {
  const settings = settingsRuntime(new Map([['endpoint', '']]));
  const { events, forumApi, persisted, staged } = settings;
  settings.restoreForumDns({});
  assert.deepEqual(events, [], 'Default startup does not initialize ArkWeb for DNS');
  const endpoint = 'https://resolver.test/custom';
  assert.equal(settings.saveForumDns({}, endpoint + '{?dns}'), endpoint);
  for (const bad of ['http://dns.test/x', 'https:///dns.test', 'https://name:pw@dns.test/x', 'https://dns.test/a b',
    'https://dns.test/a#fragment', 'https://dns.test/\\other']) {
    assert.throws(() => settings.saveForumDns({}, bad));
  }
  assert.equal(persisted.get('endpoint'), endpoint);
  forumApi.dnsEndpoint = '';
  settings.restoreForumDns({});
  assert.equal(forumApi.dnsEndpoint, endpoint);
  assert.deepEqual(events, [[2, endpoint], 'init', [2, endpoint]]);
  settings.failWrites(true);
  assert.throws(() => settings.saveForumDns({}, 'https://other.test/query'));
  assert.equal(staged.get('endpoint'), endpoint);
  assert.equal(forumApi.dnsEndpoint, endpoint);
  assert.deepEqual(events.at(-1), [2, endpoint]);
  settings.failWrites(false);
  settings.saveForumDns({}, '');
  assert.equal(persisted.get('endpoint'), '');
  assert.equal(forumApi.dnsEndpoint, '');
  assert.equal(events.at(-1)[0], 0);
});

test('all bundled resolvers race before any directory fetch, and the fastest normal forum response beats a challenge', async () => {
  const completions = new Map();
  const rt = automaticRuntime((_url, opts) => new Promise(resolve => completions.set(opts.dnsOverHttps, resolve)));
  const selecting = rt.selectAutomaticDoh(bootstrap, new RequestCancellation());
  assert.deepEqual(rt.calls.map(c => [c.url, c.options.method, c.options.dnsOverHttps]),
    presets.map(endpoint => ['https://linux.do/', 'HEAD', endpoint]));
  for (const [endpoint, milliseconds, response] of [
    [quad9, 20, { responseCode: 403, header: '{"Cf-Mitigated":"challenge"}' }],
    [community, 25, { responseCode: 502 }],
    [edge, 30, { responseCode: 503 }],
    [google, 70, { responseCode: 200 }],
    [bootstrap, 220, { responseCode: 302 }]
  ]) {
    rt.time(milliseconds);
    completions.get(endpoint)(response);
    await settle();
  }
  const result = await selecting;
  assert.deepEqual(result.best, { endpoint: google, status: 'reachable', elapsedMs: 70 });
  assert.deepEqual(result.attempts.map(({ status }) => status), ['reachable', 'reachable', 'challenge', 'failed', 'failed']);
  assert.equal(rt.calls.length, presets.length, 'A healthy bundled choice does not depend on GitHub');
  assert.ok(rt.calls.every(c => c.options.maxRedirects === 0 && !/cookie|authorization/i.test(JSON.stringify(c.options.header ?? {}))));
  assert.equal(rt.destroyed.length, rt.calls.length);
});

test('when bundled resolvers cannot open the forum, a bounded allowlisted directory can supply a tested alternative', async () => {
  const alternate = 'https://dns.quad9.net/new-dns-query';
  const rt = automaticRuntime((_url, opts) => {
    if (opts.method === 'GET') return { responseCode: 200, result: [
      'http://dns.google/dns-query', 'https://dns.google.example/dns-query', 'https://dns.google@localhost/dns',
      'https://dns.google/../elsewhere', 'https://127.0.0.1/test', 'https://dns.google:444/x', 'https://dns.google/?x=1',
      alternate, 'https://dns.quad9.net/dns-query-duplicate', bootstrap, alternate
    ].join('\r\n') };
    if (opts.dnsOverHttps === alternate) return { responseCode: 200 };
    if (opts.dnsOverHttps === community) return { responseCode: 403, header: { 'cf-mitigated': 'challenge' } };
    return { responseCode: 429 };
  });
  assert.equal((await rt.selectAutomaticDoh(community, new RequestCancellation())).best.endpoint, alternate);
  assert.equal(rt.calls[presets.length].url, rt.DNS_DIRECTORY_URL);
  assert.equal(rt.calls[presets.length].options.dnsOverHttps, undefined);
  assert.ok(rt.calls[presets.length].options.maxLimit < 128 * 1024);
  assert.deepEqual(rt.calls.filter(c => c.options.method === 'HEAD').map(c => c.options.dnsOverHttps), [...presets, alternate]);
  assert.ok(rt.calls.every(c => c.options.maxRedirects === 0 && !/cookie|authorization/i.test(JSON.stringify(c.options.header ?? {}))));
  assert.equal(rt.destroyed.length, rt.calls.length);
});

test('if only challenge routes respond, use the best one without mistaking other HTTP failures for connectivity', async () => {
  for (const body of ['', '<!DOCTYPE html>', 'x'.repeat(100000)]) {
    const rt = automaticRuntime((_url, opts) => {
      if (opts.method === 'GET') return { responseCode: 200, result: body };
      return opts.dnsOverHttps === community || opts.dnsOverHttps === bootstrap ?
        { responseCode: 403, header: { 'cf-mitigated': 'challenge' } } : { responseCode: opts.dnsOverHttps === google ? 403 : 429 };
    });
    const result = await rt.selectAutomaticDoh(community, new RequestCancellation());
    assert.equal(result.best.endpoint, community, 'On a timing tie prefer the existing equally healthy resolver');
    assert.equal(result.best.status, 'challenge');
    assert.equal(result.attempts.filter(a => a.status === 'failed').length, 3);
    assert.equal(rt.calls.length, presets.length * 2 + 1);
  }
  const down = automaticRuntime(() => { throw Error('unavailable'); });
  const exhausted = await down.selectAutomaticDoh('https://unknown.example/q', new RequestCancellation());
  assert.equal(exhausted.best, undefined);
  assert.deepEqual(exhausted.attempts.map(a => a.endpoint), presets);
});

test('when native TLS fails, only a well-formed forum ECH DNS answer makes an ArkWeb candidate', async () => {
  function echAnswer(question, trouble = '') {
    const bytes = Uint8Array.from([...new Uint8Array(question), 192, 12, 0, 65, 0, 1, 0, 0, 0, 60,
      0, 12, 0, 1, 0, 0, 5, 0, 5, 0, 3, 0xfe, 0x0d, 0]);
    bytes[2] = 0x81;
    bytes[7] = 1;
    if (trouble === 'wrong-question') bytes[14] = 120;
    if (trouble === 'wrong-owner') bytes[27] = 13;
    if (trouble === 'truncated') return bytes.slice(0, -1).buffer;
    return bytes.buffer;
  }
  const rt = automaticRuntime((address, opts) => {
    if (opts.method !== 'POST') throw Error('native TLS or directory unavailable');
    assert.equal(opts.header.Accept, 'application/dns-message');
    assert.equal(opts.header['Content-Type'], 'application/dns-message');
    assert.deepEqual([...new Uint8Array(opts.extraData).slice(22)], [0, 65, 0, 1]);
    return { responseCode: 200, result: echAnswer(opts.extraData,
      { [bootstrap]: 'wrong-question', [google]: 'wrong-owner', [quad9]: 'truncated', [community]: 'truncated' }[address]) };
  });
  const selected = await rt.selectAutomaticDoh('', new RequestCancellation());
  assert.deepEqual(selected.best, { endpoint: edge, status: 'ech', elapsedMs: 1 });
  assert.equal(selected.attempts.filter(attempt => attempt.status === 'ech').length, 1);
  assert.deepEqual(rt.calls.filter(c => c.options.method === 'POST').map(c => c.url), presets);
});

test('cancellation destroys each in-flight probe and prevents any fallback requests', async () => {
  const stop = new RequestCancellation();
  const completions = [];
  const cancel = automaticRuntime(() => new Promise(resolve => completions.push(resolve)));
  const pending = cancel.selectAutomaticDoh('', stop);
  assert.equal(cancel.calls.length, presets.length);
  stop.cancel();
  for (const complete of completions) complete({ responseCode: 200 });
  assert.deepEqual(await pending, { attempts: [] });
  assert.equal(cancel.calls.length, presets.length);
  assert.equal(cancel.destroyed.length, presets.length);
  assert.equal(stop.handlers.size, 0);
});

test('new install immediately uses DoH, refreshes once, and a restart keeps the verified selection until expiry', async () => {
  const persisted = new Map();
  let count = 0;
  const select = async () => { count++; return resolveWith(quad9); };
  const rt = settingsRuntime(persisted, select);
  rt.restoreForumDns({});
  assert.equal(rt.forumDns.automatic, true);
  assert.equal(rt.forumApi.dnsEndpoint, bootstrap);
  assert.deepEqual(rt.events, ['init', [2, bootstrap]]);
  await Promise.all([rt.refreshAutomaticDns({}), rt.refreshAutomaticDns({})]);
  assert.equal(rt.forumDns.endpoint, quad9);
  const restart = settingsRuntime(persisted, select);
  restart.restoreForumDns({});
  assert.equal(restart.forumApi.dnsEndpoint, quad9);
  await restart.refreshAutomaticDns({});
  assert.equal(count, 1);
  persisted.set('auto_cache', JSON.stringify({ endpoint: quad9, refreshAfter: Date.now() - 1 }));
  const expired = settingsRuntime(persisted, select);
  expired.restoreForumDns({});
  await expired.refreshAutomaticDns({});
  assert.equal(count, 2);
});

test('an explicit system or custom choice wins over an in-flight update and survives upgrade and restart', async () => {
  for (const endpoint of ['', 'https://my-dns.example/query']) {
    let resolve, token;
    const rt = settingsRuntime(new Map(), (_current, t) => { token = t; return new Promise(r => { resolve = r; }); });
    rt.restoreForumDns({});
    const pending = rt.refreshAutomaticDns({});
    rt.saveForumDns({}, endpoint);
    assert.equal(token.isCancelled, true);
    resolve(resolveWith(quad9));
    await pending;
    assert.equal(rt.forumApi.dnsEndpoint, endpoint);
    const restart = settingsRuntime(rt.persisted, () => assert.fail('manual choices must not fetch a directory'));
    restart.restoreForumDns({});
    await restart.refreshAutomaticDns({});
    assert.equal(restart.forumDns.automatic, false);
    assert.equal(restart.forumDns.endpoint, endpoint);
  }
});

test('automatic refresh cannot overwrite a temporary diagnostic mode; leaving restores the latest selection', async () => {
  const rt = settingsRuntime();
  rt.restoreForumDns({});
  rt.startProbeWebDns('');
  await rt.refreshAutomaticDns({});
  assert.equal(rt.events.at(-1)[0], 0);
  assert.equal(rt.forumApi.dnsEndpoint, quad9);
  rt.restoreSelectedWebDns();
  assert.deepEqual(rt.events.at(-1), [2, quad9]);
});

test('the first manual speed test keeps the saved selection until a winner is found and can be retried after failure', async () => {
  const manual = 'https://custom.example/dns-query';
  const persisted = new Map([['endpoint', manual]]);
  let finish;
  let checks = 0;
  const rt = settingsRuntime(persisted, () => {
    checks++;
    return new Promise(resolve => { finish = resolve; });
  });
  rt.restoreForumDns({});
  rt.useAutomaticDns({});
  assert.equal(rt.forumDns.endpoint, manual);
  finish({ attempts: presets.map(endpoint => ({ endpoint, status: 'failed', elapsedMs: 0 })) });
  await settle();
  await rt.refreshAutomaticDns({});
  assert.equal(checks, 1);
  assert.equal(rt.forumDns.endpoint, manual);
  assert.equal(rt.forumDns.automatic, false);
  assert.equal(persisted.get('endpoint'), manual);
  assert.equal(rt.forumDns.attempts.length, presets.length);
  assert.ok(rt.forumDns.error);
  rt.useAutomaticDns({});
  rt.useAutomaticDns({});
  assert.equal(checks, 2);
  finish(resolveWith(community, 'challenge'));
  await settle();
  assert.equal(rt.forumDns.error, '');
  assert.equal(rt.forumApi.dnsEndpoint, community);
  assert.equal(persisted.get('endpoint'), 'auto');
  const ttl = JSON.parse(persisted.get('auto_cache')).refreshAfter - Date.now();
  assert.ok(ttl > 0 && ttl <= 15 * 60000);
});

test('a failed auto preference write rolls back both the chosen mode and the newly measured address', async () => {
  const savedCache = JSON.stringify({ endpoint: community, refreshAfter: Date.now() - 1 });
  const persisted = new Map([['endpoint', ''], ['auto_cache', savedCache]]);
  const rt = settingsRuntime(persisted);
  rt.restoreForumDns({});
  rt.failWrites(true);
  await rt.refreshAutomaticDns({}, true);
  assert.deepEqual([...rt.staged], [...persisted]);
  assert.equal(rt.forumDns.automatic, false);
  assert.equal(rt.forumApi.dnsEndpoint, '');
  assert.deepEqual(rt.events, [[2, quad9], [0, 'https://dns.alidns.com/dns-query']]);
});
const trace = 'h=linux.do\nip=192.0.2.10\ntls=TLSv1.3\nsni=encrypted\n';
function probeRuntime(respond = async () => ({ responseCode: 200, result: trace })) {
  const calls = [];
  let destroyed = 0;
  const exports = load(source('services/ConnectionProbe'), { RequestCancellation, http: {
    RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'string' },
    createHttp: () => ({ request: (url, options) => { calls.push({ url, options }); return respond(); },
      destroy() { destroyed++; } })
  } });
  return { ...exports, calls, destroyed: () => destroyed };
}

test('only validated server handshake fields appear in summaries, never trace addresses or HTML', () => {
  const rt = probeRuntime();
  assert.equal(rt.connectionTraceSummary(trace), 'TLSv1.3 · 服务端确认域名已加密');
  assert.equal(rt.browserTraceSummary(JSON.stringify(trace)), rt.connectionTraceSummary(trace));
  assert.match(rt.connectionTraceSummary(trace.replace('encrypted', 'plaintext')), /未加密目标域名/);
  for (const invalid of ['<html>Just a moment</html>', trace.replace('linux.do', 'evil.test'),
    trace.replace('TLSv1.3', 'private-data'), trace.replace('sni=encrypted', 'sni=untrusted')]) {
    assert.match(rt.connectionTraceSummary(invalid), /未取得有效握手回执/);
  }
  assert.equal(rt.connectionTraceSummary(trace).includes('192.0.2.10'), false);
  // Hidden Web components may have no rendered innerText while the trace DOM is valid.
  const page = { location: { origin: 'https://linux.do' }, document: { body: { innerText: '', textContent: trace } } };
  const filtered = new Function('location', 'document', `return ${rt.connectionTraceScript()}`)(page.location, page.document);
  assert.equal(filtered.includes('ip='), false);
  assert.equal(filtered, 'h=linux.do\ntls=TLSv1.3\nsni=encrypted');
  const control = trace.replace('h=linux.do', 'h=crypto.cloudflare.com');
  assert.match(rt.connectionTraceSummary(control), /未取得/);
  assert.match(rt.connectionTraceSummary(control, true), /域名已加密/);
});

test('native probes use per-request DoH without cookies, auth headers, redirects or forum writes', async () => {
  for (const doh of [false, true]) {
    const rt = probeRuntime();
    const token = new RequestCancellation();
    assert.match(await rt.probeNativeConnection(doh, token), /域名已加密/);
    const { url, options } = rt.calls[0];
    assert.equal(url, 'https://linux.do/cdn-cgi/trace');
    assert.deepEqual(options.header, { Accept: 'text/plain' });
    assert.equal(options.method, 'GET');
    assert.equal(options.maxRedirects, 0);
    assert.equal(options.dnsOverHttps, doh ? rt.CONNECTION_PROBE_DOH : undefined);
    assert.equal(token.handlers.size, 0);
    assert.equal(rt.destroyed(), 1);
  }
});

test('cancelled and blocked probes do not claim encrypted connectivity', async () => {
  const rt = probeRuntime(() => new Promise(() => {}));
  const token = new RequestCancellation();
  const pending = rt.probeNativeConnection(true, token);
  token.cancel();
  assert.equal(await pending, '检测已取消');
  assert.equal(token.handlers.size, 0);
  const blocked = probeRuntime(async () => ({ responseCode: 403, result: trace }));
  assert.equal(await blocked.probeNativeConnection(true, new RequestCancellation()), 'HTTP 403 · 未取得有效握手回执');
  const failed = probeRuntime(async () => { throw { code: 2300035, message: 'private URL or certificate detail' }; });
  assert.equal(await failed.probeNativeConnection(true, new RequestCancellation()), '连接未完成（错误码 2300035）');
});

test('leaving diagnostics cancels pending work, removes its private Web and resets DNS', async () => {
  const pageSource = source('pages/ConnectionProbePage');
  const start = pageSource.indexOf('export struct ConnectionProbePage');
  const end = pageSource.indexOf('  build()', start);
  const dns = [];
  const pageClass = pageSource.slice(start, end).replace('export struct', 'export class') + '\n}';
  const { ConnectionProbePage } = load(pageClass, {
    CONNECTION_PROBE_DOH: 'https://dns.alidns.com/dns-query',
    forumApi: { dnsEndpoint: 'https://resolver.test/query' }, forumDns: { endpoint: 'https://resolver.test/query', automatic: false },
    restoreSelectedWebDns: () => dns.push('https://resolver.test/query'),
    webview: { WebviewController: class { static setHttpDns(...args) { dns.push(args); } }, SecureDnsMode: { OFF: 0 } }
  });
  const page = new ConnectionProbePage();
  const token = new RequestCancellation();
  page.cancellation = token;
  page.webEnabled = true; page.busy = true;
  page.stop();
  assert.equal(token.isCancelled, true);
  assert.equal(page.webEnabled, false);
  assert.equal(page.busy, false);
  assert.deepEqual(dns, ['https://resolver.test/query']);
  assert.match(pageSource, /incognitoMode: true/);
});
