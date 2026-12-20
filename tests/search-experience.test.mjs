import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const compiler = [process.env.DEVECO_TYPESCRIPT_PATH,
  '/Applications/DevEco-Studio.app/Contents/tools/hvigor/hvigor/node_modules/typescript/lib/typescript.js',
  '/Applications/DevEco-Studio.app/Contents/tools/arktsdoc/node_modules/typescript/lib/typescript.js'
].find(candidate => candidate && existsSync(candidate));
assert.ok(compiler, 'DevEco SDK TypeScript is required.');
const ts = require(compiler);
function load(path, bindings = {}) {
  const source = readFileSync(new URL(`../app/entry/src/main/ets/${path}`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source.replace(/^import [\s\S]*?;\r?\n/gm, ''), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const module = { exports: {} };
  new Function('module', 'exports', ...Object.keys(bindings), compiled)(module, module.exports, ...Object.values(bindings));
  return module.exports;
}
const models = load('models/ForumModels.ets');
const wire = load('services/ForumWire.ets', models);
const policy = load('services/SearchPolicy.ets');
const { ForumSearchHistoryStore } = load('services/SearchHistoryStore.ets', policy);
const { ForumApi, ForumApiError, ForumErrorKind } = load('services/ForumApi.ets', { ...models, ...wire });
const entry = (query, changes = {}) => ({ query, titleOnly: false, categoryId: 0, categoryName: '', tags: '', author: '', orderIndex: 0, ...changes });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};

test('advanced controls generate the documented Discourse title/category/tag/author query', () => {
  const result = policy.buildForumSearchQuery(entry('鸿蒙 客户端', {
    titleOnly: true, categoryId: 42, categoryName: '开发调优, Lv1', tags: '#鸿蒙,人工智能，鸿蒙', author: '@Neo'
  }));
  assert.deepEqual(result, { query: '鸿蒙 客户端 in:title category:42 tags:鸿蒙,人工智能 @Neo', error: '' });
  assert.equal(policy.buildForumSearchQuery(entry('', { categoryId: 42 })).query, 'category:42');
  assert.equal(policy.buildForumSearchQuery(entry('"exact phrase" after:2026-01-01')).query, '"exact phrase" after:2026-01-01');
  assert.equal(policy.forumSearchCriteriaSummary(entry('x', { titleOnly: true, categoryId: 42,
    categoryName: '开发调优', tags: '鸿蒙', author: '@Neo' })), '仅标题 · 开发调优 · #鸿蒙 · @Neo');
});

test('dedicated fields cannot inject extra filters and title-only still needs content or another scope', () => {
  assert.ok(policy.buildForumSearchQuery(entry('', { titleOnly: true })).error);
  assert.ok(policy.buildForumSearchQuery(entry('x', { author: 'Neo order:likes' })).error);
  assert.ok(policy.buildForumSearchQuery(entry('x', { tags: '鸿蒙,order:latest' })).error);
  assert.ok(policy.buildForumSearchQuery(entry('x', { categoryId: NaN })).error);
  assert.ok(policy.buildForumSearchQuery(entry('x', { tags: Array.from({ length: 11 }, (_, index) => `t${index}`).join(',') })).error);
  assert.ok(policy.buildForumSearchQuery(entry('x'.repeat(1001))).error);
});

test('topic search keeps the visible scope last and leaves ordinary search unchanged', () => {
  assert.equal(policy.buildForumSearchQuery(entry('关键词 topic:999'), 42).query, '关键词 topic:999 topic:42');
  assert.equal(policy.buildForumSearchQuery(entry('关键词'), 0).query, '关键词');
  assert.ok(policy.buildForumSearchQuery(entry('关键词'), -42).error);
});

test('main and topic recent searches persist to different account-scoped keys', async () => {
  const data = new Map();
  const preferences = { getPreferences: async () => ({
    get: async (key, fallback) => data.get(key) ?? fallback,
    put: async (key, value) => { data.set(key, value); }, flush: async () => {}
  }) };
  const { ForumSearchHistoryPreferences } = load('services/SearchHistoryPreferences.ets', { preferences });
  const main = new ForumSearchHistoryPreferences({}, 0);
  const topic = new ForumSearchHistoryPreferences({}, 42);
  await main.write('search_history_7', '["main"]');
  await topic.write('search_history_7', '["topic"]');
  assert.equal(await main.read('search_history_7'), '["main"]');
  assert.equal(await topic.read('search_history_7'), '["topic"]');
  assert.equal(await topic.read('search_history_8'), '[]');
  assert.deepEqual([...data.keys()], ['search_history_7', 'search_history_7_topic_42']);
});

test('recent searches preserve structured filters and sort, bound history, and discard malformed records', () => {
  const first = entry('Harmony', { titleOnly: true, categoryId: 42, categoryName: '开发调优', author: '@Neo', orderIndex: 4 });
  const result = policy.normalizeForumSearchHistory([first, entry('harmony', { ...first, query: 'harmony' }), null,
    entry('bad', { author: 'in:all-pms' }), ...Array.from({ length: 20 }, (_, index) => entry(`q${index}`))]);
  assert.equal(result.length, 12);
  assert.equal(result[0].query, 'Harmony');
  assert.equal(result[0].author, 'Neo');
  assert.equal(result[0].orderIndex, 4);
  assert.equal(result[1].query, 'q0');
});

test('late storage reads remain scoped to their explicit account and the guest has a separate key', async () => {
  const old = deferred();
  const seen = [];
  const storage = {
    read: async key => { seen.push(key); return key === 'search_history_7' ? old.promise : JSON.stringify([entry(key)]); },
    write: async () => {}
  };
  const store = new ForumSearchHistoryStore(storage);
  const pending = store.read(7);
  assert.equal((await store.read(8))[0].query, 'search_history_8');
  assert.equal((await store.read(0))[0].query, 'search_history_0');
  old.resolve(JSON.stringify([entry('old account')]));
  assert.equal((await pending)[0].query, 'old account');
  assert.equal((await store.read(8))[0].query, 'search_history_8');
  assert.deepEqual(seen, ['search_history_7', 'search_history_8', 'search_history_0']);
});

test('clearing while an earlier search awaits history prevents that record from being resurrected', async () => {
  const read = deferred();
  const saved = [];
  const store = new ForumSearchHistoryStore({ read: async () => read.promise, write: async (_key, value) => { saved.push(value); } });
  const earlier = store.remember(7, entry('earlier search'));
  await store.clear(7);
  read.resolve(JSON.stringify([entry('old disk record')]));
  assert.deepEqual(await earlier, []);
  assert.deepEqual(await store.read(7), []);
  assert.deepEqual(saved, ['[]']);
});

test('history writes serialize remember/delete/clear so a slow save cannot overwrite a later clear', async () => {
  const firstWrite = deferred();
  const started = deferred();
  const saved = [];
  const store = new ForumSearchHistoryStore({ read: async () => '[]', write: async (_key, value) => {
    saved.push(value); if (saved.length === 1) { started.resolve(); await firstWrite.promise; }
  } });
  const remember = store.remember(7, entry('remember me'));
  await started.promise;
  const clear = store.clear(7);
  assert.equal(saved.length, 1);
  firstWrite.resolve();
  await Promise.all([remember, clear]);
  assert.equal(saved[1], '[]');
  assert.deepEqual(await store.read(7), []);
  await store.remember(8, entry('other account'));
  await store.remove(8, entry('other account'));
  assert.deepEqual(await store.read(8), []);
});

test('six search sorts keep scope and server hit floor reaches the result instead of always first post', async () => {
  const api = new ForumApi();
  api.get = async path => {
    const parsed = new URL(path, 'https://linux.do');
    const query = parsed.searchParams.get('q');
    assert.match(query, /category:42/);
    assert.equal(parsed.searchParams.get('page'), '2');
    return JSON.stringify({ topics: [{ id: 10, title: '命中回复' }, { id: 11, title: '兼容无楼层' }],
      posts: [{ id: 100, topic_id: 10, post_number: 17, username: 'Neo', blurb: '命中内容' },
        { id: 101, topic_id: 11, post_number: 0, username: 'other' }],
      grouped_search_result: { more_full_page_results: true } });
  };
  for (const option of models.searchOrders) {
    const result = await api.search('鸿蒙 category:42', 2, option.value);
    assert.equal(result.postNumbers.get(10), 17);
    assert.equal(result.postNumbers.get(11), 1);
    assert.equal(result.excerpts.get(10), '命中内容');
    assert.equal(result.hasMore, true);
  }
});

test('a search response from a previous account is cancelled before mapping private hits', async () => {
  const api = new ForumApi();
  const response = deferred();
  api.get = async () => response.promise;
  const search = api.search('private');
  api.resetSessionContext();
  const rejected = assert.rejects(search, error => error.kind === ForumErrorKind.Cancelled);
  response.resolve(JSON.stringify({ topics: [{ id: 99, title: 'private' }], posts: [] }));
  await rejected;
});

test('the production topic-search page preserves multiple floor hits and rejects a server fallback to global scope', async () => {
  const source = readFileSync(new URL('../app/entry/src/main/ets/pages/SearchPage.ets', import.meta.url), 'utf8');
  const body = source.match(/  private async search\(reset: boolean\): Promise<void> \{([\s\S]+?)\n  \}\n\n  @Builder\n  filtersSheet/);
  assert.ok(body, 'production search method remains available');
  const compiled = ts.transpileModule(`async function search(reset: boolean): Promise<void> {${body[1]}\n}\nmodule.exports = search;`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const session = { user: { id: 7 } };
  let response = { items: [{ topic: { id: 42 } }], excerpts: new Map(), postNumbers: new Map([[42, 17]]),
    postMatches: [{ id: 'p17', topicId: 42, postNumber: 17 }, { id: 'p22', topicId: 42, postNumber: 22 }], hasMore: false };
  const api = { search: async () => response };
  const module = { exports: {} };
  new Function('module', 'buildForumSearchQuery', 'searchOrders', 'RequestCancellation', 'ForumApiError', 'ForumErrorKind',
    'forumApi', 'forumSession', 'plainText', 'Edge', compiled)(module, policy.buildForumSearchQuery, models.searchOrders,
    load('services/ForumApi.ets', { ...models, ...wire }).RequestCancellation,
    load('services/ForumApi.ets', { ...models, ...wire }).ForumApiError, ForumErrorKind, api, session, value => value, { Top: 0 });
  const page = { active: true, visible: true, historyOwnerId: 7, historyScopeId: 42, topicScopeId: 42, busy: false, orderIndex: 0, items: [], postMatches: [],
    criteria: () => entry('关键词'), historyEntry: () => entry('关键词'), listScroller: { scrollEdge: () => {} },
    remember: async () => {}, excerpts: new Map(), postNumbers: new Map() };
  await module.exports.call(page, true);
  assert.deepEqual(page.postMatches.map(match => match.postNumber), [17, 22]);
  assert.equal(page.error, '');
  response = { ...response, items: [{ topic: { id: 999 } }] };
  await module.exports.call(page, true);
  assert.equal(page.items.length, 0);
  assert.equal(page.postMatches.length, 0);
  assert.match(page.error, /未保持指定范围/);
});

test('only explicit unfiltered global submissions open a link, without a search or history write', () => {
  const code = readFileSync(new URL('../app/entry/src/main/ets/pages/SearchPage.ets', import.meta.url), 'utf8');
  const methods = code.slice(code.indexOf('  get directTopic()'), code.indexOf('  private async search(reset:'));
  const clear = code.slice(code.indexOf('  private clearResults()'), code.indexOf('  private criteria()'));
  const { parseTopicLink } = load('services/TopicLink.ets');
  const compiled = ts.transpileModule('export class Search {\n' + methods + clear + '\n}', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const module = { exports: {} };
  new Function('module', 'exports', 'parseTopicLink', 'forumSession', compiled)(
    module, module.exports, parseTopicLink, { user: { id: 7 } });
  const page = new module.exports.Search();
  const opened = [];
  let searches = 0, cancelled = 0;
  const query = '  https://linux.do/t/topic/42/17?u=guest#reply  ';
  Object.assign(page, { active: true, visible: true, historyOwnerId: 7, historyScopeId: 0, topicScopeId: 0, filterCount: 0, query, busy: true,
    resumeSearch: true, request: { cancel: () => { ++cancelled; } }, search: () => { ++searches; },
    onOpenTopic: (...args) => opened.push(args) });
  page.submitSearch();
  assert.deepEqual(opened, [[42, 17]]);
  assert.equal(searches, 0);
  assert.equal(cancelled, 1);
  assert.equal(page.resumeSearch, false);
  assert.equal(page.query, '');
  for (const [topicScopeId, filterCount, text] of [[42, 0, query], [0, 1, query], [0, 0, '普通查询'],
    [0, 0, 'https://linux.do.evil.test/t/42']]) {
    Object.assign(page, { topicScopeId, historyScopeId: topicScopeId, filterCount, query: text });
    page.submitSearch();
  }
  assert.equal(searches, 4);
  assert.equal(opened.length, 1);
});

function searchScreen() {
  const raw = readFileSync(new URL('../app/entry/src/main/ets/pages/SearchPage.ets', import.meta.url), 'utf8');
  const body = raw.slice(raw.indexOf('  @Param appearance:'), raw.indexOf('  @Builder\n  filtersSheet'))
    .replace(/@(Param|Local|Event) /g, '').replace(/@(Computed|Monitor\([^\n]*\))\s*/g, '');
  const input = raw.slice(raw.indexOf('Search({ value: this.query')).match(
    /\.onChange\(\(value: string\): void => \{([\s\S]*?)\}\)\s*\.onSubmit\(\(\): void => \{ this\.submitSearch\(\);/);
  assert.ok(input, 'Use the actual query input handler.');
  const code = input[1];
  const compiled = ts.transpileModule('export class Screen {\n' + body + '\ntypeQuery(value:string):void {'+code+'}\n}', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const calls = [], remembered = [], opened = [];
  const session = { user: { id: 7 } };
  const bindings = { ForumApiError, ForumErrorKind, plainText: value => value, ...policy, ...models, ...load('services/TopicLink.ets'), forumSession: session,
    Scroller: class { scrollEdge() {} }, loadAppearanceSettings: () => ({}), Edge: { Top: 0 },
    RequestCancellation: load('services/ForumApi.ets', { ...models, ...wire }).RequestCancellation,
    forumApi: { async search(q) { calls.push(q); return { items: [], excerpts: new Map(), hasMore: false }; } } };
  const exports = {};
  new Function('exports', ...Object.keys(bindings), compiled)(exports, ...Object.values(bindings));
  const page = new exports.Screen();
  Object.assign(page, { visible: true, historyOwnerId: 7, historyScopeId: 0, onOpenTopic: (...args) => opened.push(args),
    historyStore: { async remember(id, item) { remembered.push(item); return [item]; } } });
  return { page, calls, remembered, opened, session,api:bindings.forumApi };
}

test('implicit search paths never send, save or navigate an unfiltered direct topic link', async () => {
  const { page, calls, remembered, opened } = searchScreen();
  page.query = 'https://linux.do/t/topic/11/123456?u=mock';
  page.orderIndex = 1;
  await page.search(true);
  page.author = 'demo';
  page.resetFilters();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
  assert.deepEqual(remembered, []);
  assert.deepEqual(opened, []);
  page.submitSearch();
  assert.deepEqual(opened, [[11, 123456]]);
  assert.equal(page.query, '');
});

test('scoped and filtered text searches retain their criteria even for a link-shaped query', async () => {
  const { page, calls, opened } = searchScreen();
  page.query = 'https://linux.do/t/topic/11/73';
  page.historyScopeId = page.topicScopeId = 11;
  await page.search(true);
  page.historyScopeId = page.topicScopeId = 0;
  page.author = 'demo';
  await page.search(true);
  assert.deepEqual(calls, [page.query + ' topic:11', page.query + ' @demo']);
  assert.deepEqual(opened, []);
});

test('late history writes from an old topic cannot populate the new topic on the same account', async () => {
  for (const action of ['remember', 'remove']) {
    const { page } = searchScreen();
    const wait = deferred();
    page.historyScopeId = page.topicScopeId = 11;
    page.historyStore = { [action]: () => wait.promise };
    const pending = action === 'remember' ? page.remember(entry('old'), 7) : page.removeHistory(entry('old'));
    page.historyScopeId = page.topicScopeId = 12;
    page.historyStore = {};
    page.history = [entry('new')];
    wait.resolve([entry('old')]);
    await pending;
    assert.deepEqual(page.history.map(item => item.query), ['new']);
  }
});

test('history labels distinguish sort variants without duplicating default filters', () => {
  const { page } = searchScreen();
  assert.equal(page.historySummary(entry('断点续读')), '');
  assert.equal(page.historySummary(entry('断点续读', { orderIndex: 1 })), '最新帖子');
  assert.equal(page.historySummary(entry('断点续读', { orderIndex: 2, tags: '阅读' })), '赞最多 · #阅读');
});

const resultFor = id => ({items:[{topic:{id}}],excerpts:new Map(),postNumbers:new Map([[id,7]]),hasMore:true});
const finishCatalog = () => new Promise(resolve=>setImmediate(resolve));

test('catalog: changing the keyword rejects a late result without submitting the draft text',async()=>{
  const {page,api,calls,remembered}=searchScreen();
  const gate=deferred();
  api.search=(...args)=>{calls.push(args);return gate.promise;};
  page.query='甲';const request=page.search(true);
  page.typeQuery('乙');
  gate.resolve(resultFor(1));await request;
  assert.equal(page.items.length,0);
  assert.equal(page.searched,false);
  assert.equal(page.busy,false);
  assert.equal(calls.length,1);
  assert.equal(remembered.length,0);
});

test('catalog: removing the last filter in the sheet clears the result and continuation cursor',async()=>{
  const {page,api}=searchScreen();
  api.search=async()=>resultFor(1);
  page.categoryId=12; page.categoryName='开发'; await page.search(true);
  page.filtersOpen=true; page.draftCategoryId=0; page.draftCategoryName='';
  page.applyFilters();
  assert.equal(page.items.length,0);
  assert.equal(page.hasMore,false);
  assert.equal(page.submittedQuery,'');
  assert.equal(page.searched,false);
});

test('catalog: a covered pagination read cannot rewind a completed search or duplicate its history',async()=>{
  const {page,api,remembered}=searchScreen();
  const calls=[],gate=deferred();
  let tops=0;
  page.listScroller.scrollEdge=()=>tops++;
  api.search=async(q,n,order,token)=>{calls.push({q,n,order,token});return n===3?gate.promise:resultFor(n);};
  page.query='进度';page.tagsText='鸿蒙';page.orderIndex=2;
  await page.search(true);await page.search(false);
  const old=page.search(false);
  page.active=false;page.activeChanged();page.active=true;page.activeChanged();
  gate.resolve(resultFor(3));await old;await finishCatalog();
  assert.equal(calls.length,3);
  assert.equal(calls[2].token.isCancelled,true);
  assert.deepEqual(page.items.map(v=>v.topic.id),[1,2]);
  assert.equal(page.page,2);
  assert.equal(tops,1);
  assert.equal(remembered.length,1);
});

test('catalog: a stale history row never launches a previous account query in a new account',async()=>{
  const {page,session,calls,remembered}=searchScreen();
  const old=entry('旧范围',{categoryId:42,categoryName:'旧分区',tags:'旧标签'});
  page.history=[old];
  session.user={id:9};page.historyStore.read=async()=>[];
  page.reload();await finishCatalog();
  page.reuseHistory(old);await finishCatalog();
  assert.equal(calls.length,0);
  assert.equal(remembered.length,0);
  assert.equal(page.query,'');
  assert.equal(page.categoryId,0);
});

test('catalog: topic-scoped search receives the session reload signal and clears pending filter edits',async()=>{
  const {page,session}=searchScreen();
  page.topicScopeId=11;page.historyScopeId=11;
  page.historyStore.read=async()=>[];
  Object.assign(page,{query:'旧搜索',items:[{topic:{id:11}}],filtersOpen:true,draftCategoryId:12,
    draftCategoryName:'旧分类',draftTags:'私有',draftAuthor:'old',draftTitleOnly:true});
  session.user={id:9};
  const index=readFileSync(new URL('../app/entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
  const route=index.slice(index.indexOf("name === 'search-topic'"),index.indexOf("name === 'drafts'"));
  if (/reloadSignal: [^,\n]*forumSession\.revision/.test(route)) page.reload();
  await finishCatalog();
  assert.deepEqual([page.query,page.items.length,page.filtersOpen,page.draftCategoryId,page.draftCategoryName,page.draftTags,page.draftAuthor,page.draftTitleOnly],['',0,false,0,'','','',false]);
});

test('catalog: quick category, tag and sort changes keep only the latest result and matching retry',async()=>{
  const {page,api,remembered}=searchScreen();
  const gates=[deferred(),deferred(),deferred()],calls=[];
  api.search=(q,n,order,t)=>{calls.push({q,n,order,t});return gates[calls.length-1]?.promise ?? Promise.resolve(resultFor(4));};
  page.query='进度';
  page.categoryId=11;const first=page.search(true);
  page.categoryId=12;page.tagsText='鸿蒙';const second=page.search(true);
  page.orderIndex=2;const last=page.search(true);
  gates[2].reject(new Error('offline'));await last;
  gates[1].resolve(resultFor(2));gates[0].resolve(resultFor(1));await Promise.all([first,second]);
  assert.deepEqual(page.items,[]);assert.ok(page.error);
  assert.ok(calls[0].t.isCancelled && calls[1].t.isCancelled);
  assert.equal(remembered.length,0);
  await page.search(true);
  assert.deepEqual(page.items.map(v=>v.topic.id),[4]);
  assert.equal(calls[3].q,'进度 category:12 tags:鸿蒙');
  assert.equal(calls[3].order,models.searchOrders[2].value);
  assert.equal(remembered.length,1);
  assert.equal(remembered[0].categoryId,12);
  assert.equal(remembered[0].orderIndex,2);
});

test('catalog: activation cannot resume old criteria while the owner-change monitor is pending',async()=>{
  for (const busy of [false,true]) {
    const {page,api,session,calls}=searchScreen();
    const gate=deferred();
    page.historyStore.read=async()=>[];
    page.query='仅用于甲账号的条件'; page.categoryId=15;
    api.search=(...args)=>{calls.push(args);return busy?gate.promise:Promise.resolve(resultFor(1));};
    const old=page.search(true); if(!busy) await old;
    page.active=false;page.activeChanged();
    session.user={id:8};
    page.active=true;page.activeChanged();page.reload();
    gate.resolve(resultFor(2));await old;await finishCatalog();
    assert.equal(page.query,'');
    assert.equal(page.categoryId,0);
    assert.deepEqual(page.items,[]);
    assert.equal(calls.length,1);
  }
});

test('catalog: a failed first search has no invented zero count, while a genuine empty response does',async()=>{
  const {page,api}=searchScreen();
  page.query='关键词';
  api.search=async()=>{throw new Error('offline');};
  await page.search(true);
  assert.equal(page.resultSummary,'');
  api.search=async()=>({items:[],excerpts:new Map(),hasMore:false});
  await page.search(true);
  assert.equal(page.resultSummary,'0 个话题');
});

test('catalog: an interrupted first search resumes once with the same scope and sort',async()=>{
  const {page,api,remembered}=searchScreen();
  const gate=deferred(),calls=[];
  page.query='主题';page.categoryId=12;page.tagsText='鸿蒙';page.orderIndex=2;
  api.search=async(q,n,order,t)=>{calls.push({q,n,order,t});return calls.length===1?gate.promise:resultFor(7);};
  const old=page.search(true);
  page.active=false;page.activeChanged();page.active=true;page.activeChanged();
  gate.resolve(resultFor(1));await old;await finishCatalog();
  assert.equal(calls.length,2);
  assert.equal(calls[0].t.isCancelled,true);
  assert.equal(calls[1].q,'主题 category:12 tags:鸿蒙');
  assert.equal(calls[1].order,models.searchOrders[2].value);
  assert.deepEqual(page.items.map(v=>v.topic.id),[7]);
  assert.equal(remembered.length,1);
});

test('cross review: a search submit, sort or page request before the owner monitor may not reuse old input', async () => {
  for (const action of ['submit', 'link', 'sort', 'next']) {
    const { page, session, calls, opened, remembered } = searchScreen();
    page.query = action === 'link' ? 'https://linux.do/t/topic/42/7' : 'private filter';
    page.submittedQuery = page.query;
    session.user = { id: 8 };
    if (action === 'submit' || action === 'link') page.submitSearch();
    else await page.search(action === 'sort');
    await finishCatalog();
    assert.deepEqual([calls, opened, remembered], [[], [], []], action);
  }
});

test('independent QA: changing topic scope within one account also isolates pending search text', async () => {
  const {page,calls,remembered,opened}=searchScreen();
  page.query='from another topic';
  page.historyScopeId=7;
  page.topicScopeId=8;
  page.submitSearch();
  await finishCatalog();
  assert.deepEqual([calls,remembered,opened],[[],[],[]]);
});
