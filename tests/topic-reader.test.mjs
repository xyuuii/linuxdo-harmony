import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Execute production reader methods with the installed compiler. ArkUI layout
// and native image/photo I/O remain part of device acceptance, not this harness.
const require = createRequire(import.meta.url);
const compiler = [
  process.env.DEVECO_TYPESCRIPT_PATH,
  '/Applications/DevEco-Studio.app/Contents/tools/hvigor/hvigor/node_modules/typescript/lib/typescript.js',
  '/Applications/DevEco-Studio.app/Contents/tools/arktsdoc/node_modules/typescript/lib/typescript.js',
  '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript/lib/typescript.js'
].find(candidate => candidate && existsSync(candidate));
assert.ok(compiler, 'DevEco SDK TypeScript is required; set DEVECO_TYPESCRIPT_PATH for another installation.');
const ts = require(compiler);
const sourceRoot = fileURLToPath(new URL('../app/entry/src/main/ets/', import.meta.url));
const source = name => readFileSync(path.join(sourceRoot, name + '.ets'), 'utf8');

function extract(value, startMarker, endMarker) {
  const start = value.indexOf(startMarker);
  const end = value.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `Production source extraction failed: ${startMarker} / ${endMarker}`);
  return value.slice(start, end);
}

function load(value, bindings = {}) {
  const compiled = ts.transpileModule(value.replace(/^@ObservedV2\s*$/gm, '').replace(/@Trace /g, ''), {
    fileName: 'topic-reader-production-extract.ts',
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    reportDiagnostics: true
  });
  assert.equal((compiled.diagnostics || []).filter(item => item.category === ts.DiagnosticCategory.Error).length,
    0, 'Extracted production methods must transpile. Full ArkTS compilation is verified separately.');
  const module = { exports: {} };
  new Function('module', 'exports', ...Object.keys(bindings), compiled.outputText)
    (module, module.exports, ...Object.values(bindings));
  return module.exports;
}

const topicSource = source('pages/TopicPage');
const richSource = source('components/RichPostContent');
const rich = load(extract(richSource, 'export interface PostInline', '@ComponentV2'));
const scroll = load(source('services/TopicScrollPolicy'));
const { plainText } = load(source('services/ForumPresentation'));
const { flattenCategories } = load(source('models/ForumModels'));
const ScrollSource = { NONE: 0, DRAG: 1, FLING: 2, OTHER_USER_INPUT: 3, SCROLLER: 4, SCROLLER_ANIMATION: 5 };
const ScrollState = { Idle: 0, Scroll: 1, Fling: 2 };
const declarations = extract(topicSource, 'export interface TopicTreeRow', '@ComponentV2');
const prefix = extract(topicSource, 'export struct TopicPage', '  @Builder\n');
// Include the actual viewer-close and native-Back closures from build(), so the
// tests exercise the same closing paths while avoiding ArkUI builder syntax.
const close = /onClose: \(\): void => \{([^\n]*)\}/.exec(topicSource.slice(topicSource.indexOf('ForumImageViewer({')));
const back = /\.onBackPressed\(\(\): boolean => \{([^\n]*)\}/.exec(topicSource);
const hide = /\.onHidden\(\(\) => \{([\s\S]*?)\}\)/.exec(topicSource);
const shown = /\.onShown\(\(\) => \{([\s\S]*?)\}\)/.exec(topicSource);
const viewport = /\.onScrollIndex\(\(_start: number, _end: number, center: number\): void => \{([\s\S]*?)\}\)/.exec(topicSource);
assert.ok(close && back && hide && shown, 'Production viewer-close, native-Back and navigation lifecycle handlers must remain extractable.');
assert.ok(viewport, 'Execute the actual native viewport-index callback.');
const pageClass = (prefix + `\ncloseFromViewer(): void {${close[1]}}\nbackFromViewer(): boolean {${back[1]}}` +
  `\nnativeIndexChanged(start: number, end: number, center: number): void {${viewport[1]}}` +
  `\nhideFromNavigation(): void {${hide[1]}}\nshowFromNavigation(): void {${shown[1]}}\n}\n`)
  .replace('export struct TopicPage', 'export class TopicPage')
  .replace(/^\s*@(?:Computed|Monitor\([^\n]*\))\s*\n/gm, '\n')
  .replace(/@(Param|Event|Local) /g, '');

function readerRuntime() {
  const timers = [];
  const cancelledTimers = [];
  let timerId = 0;
  const reads = [];
  const bars = [];
  const animations = [];
  const messages = [];
  const session = { user: { id: 7 }, revision: 1 };
  const prohibited = () => { throw new Error('Native I/O is prohibited in reader method tests.'); };
  const api = { fetchTopic: prohibited, fetchPosts: prohibited, getUserAgent: prohibited, toggleReaction: prohibited,
    cachedCategories: () => [], fetchCategories: prohibited, getSessionGeneration: () => 0,
    emojiUrls: async () => new Map() };
  class ForumApiError extends Error { constructor(kind, message) { super(message); this.kind = kind; } }
  const exports = load(declarations + '\n' + pageClass, {
    forumSession: session,
    loadAppearanceSettings: () => ({}),
    parsePostContent: rich.parsePostContent,
    plainText, flattenCategories,
    postContentUrl: rich.postContentUrl,
    ...scroll,
    ScrollSource,
    ScrollState,
    curves: { springMotion: (...args) => ({ spring: args }) },
    forumApi: api, ForumApiError, ForumErrorKind: { Cancelled: 'cancelled', Forbidden: 'forbidden',
      AuthenticationRequired: 'authentication_required', VerificationRequired: 'verification_required', NotFound: 'not_found' },
    RequestCancellation: class { isCancelled = false; cancel() { this.isCancelled = true; } },
    http: { createHttp: prohibited }, fileIo: { open: prohibited },
    picker: { DocumentViewPicker: prohibited },
    photoAccessHelper: { getPhotoAccessHelper: prohibited },
    webview: { WebCookieManager: { fetchCookie: prohibited } },
    Scroller: class {
      offset = { xOffset: 0, yOffset: 0 };
      captures = 0;
      restores = [];
      indexCalls = [];
      edgeCalls = [];
      atEnd = false;
      currentOffset() { this.captures++; return { ...this.offset }; }
      isAtEnd() { return this.atEnd; }
      scrollTo(value) { this.restores.push(value); this.offset = { xOffset: value.xOffset, yOffset: value.yOffset }; }
      scrollToIndex(...args) { this.indexCalls.push(args); }
      scrollEdge(...args) { this.edgeCalls.push(args); }
    },
    ScrollAlign: { START: 'start' }, LengthMetrics: { vp: n => n },
    Edge: { Top: 'top' },
    window: { getLastWindow: async () => ({ setWindowSystemBarProperties: async value => { bars.push(value); } }) },
    $r: id => ({ id }),
    setTimeout(callback, delay) { const id = ++timerId; timers.push({ id, callback, delay }); return id; },
    clearTimeout(id) {
      cancelledTimers.push(id);
      const index = timers.findIndex(timer => timer.id === id);
      if (index >= 0) { timers.splice(index, 1); }
    }
  });
  const page = new exports.TopicPage();
  page.getUIContext = () => ({
    getPromptAction: () => ({ showToast: options => messages.push(options.message) }),
    getHostContext: () => ({
      resourceManager: { getColorSync: id => id.endsWith('page_background') ? 0xfff4f5f8 : 0xff11151d }
    }),
    animateTo(options, callback) { animations.push(options); callback(); options.onFinish?.(); }
  });
  const productionReload = page.reload.bind(page);
  page.reload = number => { reads.push(number); };
  const layout = () => { while (timers.length > 0) { timers.shift().callback(); } };
  return { ForumApiError, page, session, timers, cancelledTimers, reads, bars, animations, layout, api, productionReload, messages };
}

function imagePost(id, cooked) {
  return { id, postNumber: id, topicId: 100, cooked, replyToPostNumber: 0, replyCount: 0 };
}

test('authoritative topic access loss clears retained content, while a transient failure or missing floor does not', async () => {
  for (const [kind, floor, denied] of [['authentication_required', 1, true], ['forbidden', 3, true],
    ['not_found', 1, true], ['not_found', 3, false], ['verification_required', 1, false], ['network', 1, false]]) {
    const { page, api, productionReload, ForumApiError } = readerRuntime();
    const posts = [imagePost(1, 'cached body'), imagePost(3, 'cached reply')];
    Object.assign(page, { topicId: 100, topicOwnerId: 7, entered: true, posts, showTopicOptions: true,
      topic: { id: 100, title: 'cached title', postStream: { posts, stream: [1, 3] } } });
    page.rebuild();
    api.fetchTopic = async () => { throw new ForumApiError(kind, kind); };
    await productionReload(floor);
    assert.equal(page.error, kind);
    assert.equal(page.loading, false);
    assert.equal(page.rows.length, denied ? 0 : 2);
    assert.equal(page.topic?.title, denied ? undefined : 'cached title');
    assert.equal(page.readerPrimaryPost?.id, denied ? undefined : 1);
    assert.equal(page.currentPin()?.floor, denied ? undefined : 1);
    assert.equal(page.showTopicOptions, !denied);
  }
});

test('missing supplemental root data cannot clear a successfully loaded detail', async () => {
  const { page, api, productionReload, ForumApiError } = readerRuntime();
  Object.assign(page, { topicId: 100, topicOwnerId: 7, entered: true });
  api.fetchTopic = async () => ({ id: 100, title: 'fresh', postStream: { posts: [imagePost(3, 'reply')], stream: [1, 3] } });
  api.fetchPosts = async () => { throw new ForumApiError('forbidden', 'root unavailable'); };
  await productionReload(3);
  assert.equal(page.topic.title, 'fresh');
  assert.equal(page.rows[0].post.postNumber, 3);
  assert.equal(page.error, 'root unavailable');
});

test('reader floor progress uses the full highest floor and stays bounded across empty or stale state', () => {
  const { page } = readerRuntime();
  assert.equal(page.totalFloors, 1);
  page.topic = { highestPostNumber: 90, replyCount: 77, postStream: { stream: [1, 22] } };
  page.posts = [{ id: 22, postNumber: 42 }];
  page.currentNumber = 42;
  assert.equal(page.visibleFloor, 42);
  assert.equal(page.totalFloors, 90);
  assert.equal(page.topicReplyCount, 77);
  page.currentNumber = 150;
  assert.equal(page.visibleFloor, 90);
  page.topic = { postStream: { stream: [1, 22] } };
  assert.equal(page.totalFloors, 42, 'Loaded floor numbers can exceed the stream count after deleted posts.');
  assert.equal(page.topicReplyCount, 1);
});

test('reading progress uses the native viewport anchor instead of a barely visible trailing nested reply', () => {
  const { page } = readerRuntime();
  page.rows = [1, 7, 8, 9, 16, 23].map(number => ({ post: { id: number + 100, postNumber: number } }));
  page.currentNumber = 7;
  page.nativeIndexChanged(3, 6, 4);
  assert.equal(page.currentNumber, 8, 'Native center 4 maps through two leading controls to actual floor 8.');
  page.nativeIndexChanged(3, 7, 4);
  assert.equal(page.currentNumber, 8, 'A newly appearing bottom reply cannot take over an unchanged reading anchor.');
  page.rows = [1, 147, 9, 196].map(number => ({ post: { id: number + 200, postNumber: number } }));
  page.nativeIndexChanged(2, 5, 3);
  assert.equal(page.currentNumber, 147, 'Visual tree order is not numeric floor order or a List index.');
});

test('explicit floor navigation keeps its target through programmatic layout and releases only on real user movement', () => {
  const { page } = readerRuntime();
  page.rows = [1, 7, 8, 9, 16].map(number => ({ post: { id: number + 100, postNumber: number } }));
  page.pendingNumber = 7;
  page.locatePending();
  assert.equal(page.currentNumber, 7); assert.equal(page.highlightedId, 107);
  assert.deepEqual(page.scroller.indexCalls, [[3, false, 'start']]);
  page.nativeIndexChanged(3, 6, 4);
  assert.equal(page.currentNumber, 7, 'Initial layout cannot replace a just-requested floor with another visible reply.');
  page.readScroll(25, ScrollState.Scroll, ScrollSource.SCROLLER);
  assert.equal(page.currentNumber, 7, 'Programmatic scrolling preserves the explicit destination.');
  page.readScroll(0, ScrollState.Scroll, ScrollSource.DRAG);
  assert.equal(page.currentNumber, 7, 'A touch without movement is not new reading.');
  page.readScroll(5, ScrollState.Scroll, ScrollSource.DRAG);
  assert.equal(page.currentNumber, 8);
  assert.equal(page.highlightedId, 107, 'The blue requested-floor marker retains its independent navigation meaning.');
});

test('status/footer rows, invalid native indices and covered readers cannot fabricate a new reading floor', () => {
  const { page } = readerRuntime();
  page.rows = [1, 7, 16].map(number => ({ post: { id: number + 100, postNumber: number } }));
  page.currentNumber = 7;
  for (const index of [-1, 0, 1, 5, 6, 2.5, NaN, Infinity]) {
    page.nativeIndexChanged(0, 6, index); assert.equal(page.currentNumber, 7);
  }
  for (const state of ['showPicture', 'readerCovered', 'showJump', 'showTopicOptions', 'showFlag', 'showHistory', 'sharingPanelOpen']) {
    page[state] = true; page.nativeIndexChanged(2, 4, 4); assert.equal(page.currentNumber, 7, state); page[state] = false;
  }
});

test('reader category metadata uses the cached nested category and ignores late responses after ownership or navigation changes', async () => {
  const { page, api, session } = readerRuntime();
  const category = { id: 8, name: '开发调优', subcategoryList: [] };
  page.topic = { categoryId: 8 };
  api.cachedCategories = () => [{ id: 1, subcategoryList: [category] }];
  await page.loadTopicCategory(8, page.generation, session.user.id);
  assert.strictEqual(page.topicCategory, category);
  api.cachedCategories = () => [];
  for (const invalidation of ['owner', 'generation', 'hidden', 'category']) {
    session.user = { id: 7 }; page.hidden = false; page.topic = { categoryId: 8 };
    page.topicCategory = undefined;
    let release;
    api.fetchCategories = () => new Promise(resolve => { release = resolve; });
    const pending = page.loadTopicCategory(8, page.generation, 7);
    if (invalidation === 'owner') { session.user = { id: 9 }; }
    if (invalidation === 'generation') { page.generation++; }
    if (invalidation === 'hidden') { page.hidden = true; }
    if (invalidation === 'category') { page.topic = { categoryId: 11 }; }
    release([category]);
    await pending;
    assert.equal(page.topicCategory, undefined, invalidation);
  }
});

test('reaction images keep the current catalog through refresh and reject stale, hidden or other-account directories', async () => {
  const { page, api, session } = readerRuntime();
  let generation = 0;
  api.getSessionGeneration = () => generation;
  const urls = new Map([
    ['hugs', 'https://linux.do/images/emoji/twemoji/hugs.png?v=15'],
    ['bili_057', 'https://emoji.example.test/custom/bili_057.gif']
  ]);
  api.emojiUrls = async () => urls;
  await page.loadReactionEmojis(page.generation, 7);
  assert.strictEqual(page.reactionEmojiUrls, urls);
  page.accountChanged();
  assert.strictEqual(page.reactionEmojiUrls, urls, 'The same account refresh must not discard usable images.');
  for (const invalidation of ['owner', 'reader', 'api', 'hidden']) {
    session.user = { id: 7 };
    page.hidden = false;
    let release;
    api.emojiUrls = () => new Promise(resolve => { release = resolve; });
    const pending = page.loadReactionEmojis(page.generation, 7);
    if (invalidation === 'owner') { session.user = { id: 9 }; }
    if (invalidation === 'reader') { page.generation++; }
    if (invalidation === 'api') { generation++; }
    if (invalidation === 'hidden') { page.hidden = true; }
    release(new Map([['late', 'https://emoji.example.test/late.gif']]));
    await pending;
    assert.strictEqual(page.reactionEmojiUrls, urls, invalidation);
  }
  page.hidden = false;
  session.user = { id: 9 };
  page.accountChanged();
  assert.equal(page.reactionEmojiUrls.size, 0, 'Another account cannot retain the previous account directory.');
});

test('a successful topic read also resolves reaction image names without delaying the readable post', async () => {
  const { page, api, productionReload } = readerRuntime();
  const post = { ...imagePost(1, '<p>fixture</p>'), reactions: [{ id: 'hugs', count: 1 }] };
  api.fetchTopic = async () => ({ id: 100, postStream: { posts: [post], stream: [1] }, validReactions: ['hugs'] });
  let release;
  let catalogCalls = 0;
  api.emojiUrls = () => { catalogCalls++; return new Promise(resolve => { release = resolve; }); };
  page.topicId = 100;
  await productionReload(1);
  assert.equal(page.posts[0].reactions[0].id, 'hugs');
  assert.equal(page.loading, false);
  assert.equal(catalogCalls, 1);
  release(new Map([['hugs', 'https://linux.do/images/emoji/twemoji/hugs.png?v=15']]));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.reactionEmojiUrls.get('hugs'), 'https://linux.do/images/emoji/twemoji/hugs.png?v=15');
});

test('returning before a like completes queues exactly one visible server confirmation and never repeats the toggle', async () => {
  const rt = readerRuntime();
  const { page, api } = rt;
  const previous = { ...imagePost(7, '<p>fixture</p>'), currentUserReaction: undefined, reactions: [], yours: false };
  const selected = { ...previous, currentUserReaction: { id: 'heart', canUndo: true }, reactions: [{ id: 'heart', count: 1 }] };
  const confirmations = [];
  let release;
  let toggles = 0;
  api.toggleReaction = () => { toggles++; return new Promise(resolve => { release = resolve; }); };
  api.fetchTopic = async (id, number) => {
    confirmations.push({ id, number });
    return { id, title: 'Fixture topic', postStream: { posts: [selected], stream: [7] }, validReactions: ['heart'] };
  };
  page.reload = rt.productionReload;
  page.topicId = 100; page.topicOwnerId = 7; page.entered = true;
  page.currentNumber = 7; page.lastInputNumber = 1; page.posts = [previous];
  const pending = page.react(previous, 'heart');
  page.hideFromNavigation();
  page.showFromNavigation(); page.showFromNavigation();
  assert.equal(page.pendingVisibleReload, 7);
  assert.equal(confirmations.length, 0, 'The visible confirmation waits until the write receipt completes.');
  release(selected);
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(confirmations, [{ id: 100, number: 7 }]);
  assert.equal(toggles, 1, 'Re-entry must never replay a state-toggling PUT.');
  assert.equal(page.pendingVisibleReload, 0);
  assert.equal(page.posts[0].currentUserReaction.id, 'heart');
  assert.deepEqual(rt.messages, [], 'A stale mutation cannot emit feedback in the new visible generation.');
});

test('a completed like while still hidden never confirms in the background; the next shown page reads once', async () => {
  const rt = readerRuntime();
  const { page, api } = rt;
  const previous = { ...imagePost(7, '<p>fixture</p>'), currentUserReaction: undefined, reactions: [], yours: false };
  const selected = { ...previous, currentUserReaction: { id: 'heart', canUndo: true }, reactions: [{ id: 'heart', count: 1 }] };
  const confirmations = [];
  let release;
  let toggles = 0;
  api.toggleReaction = () => { toggles++; return new Promise(resolve => { release = resolve; }); };
  api.fetchTopic = async (id, number) => {
    confirmations.push({ id, number });
    return { id, title: 'Fixture topic', postStream: { posts: [selected], stream: [7] }, validReactions: ['heart'] };
  };
  page.reload = rt.productionReload;
  page.topicId = 100; page.topicOwnerId = 7; page.entered = true;
  page.currentNumber = 7; page.lastInputNumber = 1; page.posts = [previous];
  const pending = page.react(previous, 'heart');
  page.hideFromNavigation(); page.showFromNavigation(); page.hideFromNavigation();
  release(selected);
  await pending;
  assert.equal(page.pendingVisibleReload, 0);
  assert.equal(confirmations.length, 0);
  assert.equal(page.posts[0].currentUserReaction, undefined);
  assert.deepEqual(rt.messages, []);
  page.showFromNavigation();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(confirmations, [{ id: 100, number: 7 }]);
  assert.equal(toggles, 1);
});

test('same-floor edit refreshes data once, ordinary floor navigation only jumps and shown consumes pending refresh', () => {
  const { page, reads } = readerRuntime();
  const jumps = [];
  page.jump = number => { jumps.push(number); };
  page.entered = true;
  page.postNumber = 147;
  page.lastInputNumber = 147;
  page.currentNumber = 147;
  page.reloadSignal = 1;
  page.targetNumberChanged();
  assert.deepEqual(reads, [147], 'Editing an already loaded floor must re-fetch it, not only locate its old row.');
  assert.deepEqual(jumps, []);
  assert.equal(page.handledReloadSignal, 1);
  page.targetNumberChanged();
  assert.deepEqual(reads, [147], 'The consumed refresh and unchanged target must not perform a second request.');
  assert.deepEqual(jumps, []);

  page.postNumber = 148;
  page.targetNumberChanged();
  assert.deepEqual(jumps, [148]);
  assert.deepEqual(reads, [147], 'Changing only the target keeps normal cached-floor navigation.');
  page.postNumber = 149;
  page.reloadSignal = 2;
  page.targetNumberChanged();
  assert.deepEqual(reads, [147, 149]);
  assert.deepEqual(jumps, [148], 'A coalesced target and refresh change has one reload path.');

  page.hidden = true;
  page.reloadSignal = 3;
  page.currentNumber = 155;
  page.targetNumberChanged();
  assert.deepEqual(reads, [147, 149]);
  page.showFromNavigation();
  assert.deepEqual(reads, [147, 149, 149], 'Returning to a hidden editor result refreshes its floor instead of an unrelated scroll position.');
  assert.equal(page.handledReloadSignal, 3);
  page.targetNumberChanged();
  assert.deepEqual(reads, [147, 149, 149]);

  const initial = readerRuntime();
  initial.page.postNumber = 7;
  initial.page.reloadSignal = 4;
  initial.page.showFromNavigation();
  initial.page.targetNumberChanged();
  assert.deepEqual(initial.reads, [7], 'First onShown synchronizes the incoming signal before a queued monitor runs.');

  for (const busyField of ['loading', 'writeBusy']) {
    const delayed = readerRuntime();
    delayed.page.entered = true;
    delayed.page.lastInputNumber = 147;
    delayed.page.postNumber = 148;
    delayed.page.reloadSignal = 1;
    delayed.page[busyField] = true;
    delayed.page.targetNumberChanged();
    assert.deepEqual(delayed.reads, [], `${busyField} must defer the refresh request.`);
    assert.equal(delayed.page.handledReloadSignal, 0, 'A deferred signal must remain unconsumed.');
    assert.equal(delayed.page.lastInputNumber, 147, 'A deferred target must remain pending too.');
    delayed.page[busyField] = false;
    delayed.page.targetNumberChanged();
    assert.deepEqual(delayed.reads, [148], `${busyField} completion must consume the pending signal once.`);
    assert.equal(delayed.page.handledReloadSignal, 1);
    assert.equal(delayed.page.lastInputNumber, 148);
    delayed.page[busyField] = true;
    delayed.page.targetNumberChanged();
    delayed.page[busyField] = false;
    delayed.page.targetNumberChanged();
    assert.deepEqual(delayed.reads, [148], 'Busy transitions without new input cannot repeat a consumed refresh.');

    const targetOnly = readerRuntime();
    const deferredJumps = [];
    targetOnly.page.jump = number => { deferredJumps.push(number); };
    targetOnly.page.entered = true;
    targetOnly.page.postNumber = 9;
    targetOnly.page[busyField] = true;
    targetOnly.page.targetNumberChanged();
    assert.deepEqual(deferredJumps, []);
    assert.equal(targetOnly.page.lastInputNumber, 1);
    targetOnly.page[busyField] = false;
    targetOnly.page.targetNumberChanged();
    assert.deepEqual(deferredJumps, [9], 'Ordinary floor navigation must also wait until the reader is not busy.');
    assert.deepEqual(targetOnly.reads, []);
  }
});

test('a floor gallery deduplicates original images and excludes emoji, insecure pictures and other floors', () => {
  const { page } = readerRuntime();
  const current = imagePost(2,
    '<a href="/uploads/original.png"><img src="/uploads/optimized.png"></a>' +
    '<img src="/uploads/original.png"><img src="/uploads/second.jpg">' +
    '<img class="emoji" src="/images/emoji/smile.png" alt=":smile:">' +
    '<img class="emoji-custom" src="/uploads/custom-emoji.png" alt=":custom:">' +
    '<img src="http://images.example.test/insecure.png">' +
    '<iframe><img src="https://images.example.test/hidden.png"></iframe>');
  page.posts = [current, imagePost(3, '<img src="/uploads/other-floor.jpg">')];
  page.picture('https://linux.do/uploads/second.jpg', current);
  assert.deepEqual(page.pictureUrls, [
    'https://linux.do/uploads/original.png', 'https://linux.do/uploads/second.jpg'
  ]);
  assert.equal(page.pictureInitialIndex, 1);
  assert.equal(page.pictureUrl, 'https://linux.do/uploads/second.jpg');
  assert.equal(page.showPicture, true);
});

test('a standalone image does not reuse a previous floor gallery and unsafe clicks never open the viewer', () => {
  const { page } = readerRuntime();
  page.picture('/uploads/first.png', imagePost(2, '<img src="/uploads/first.png"><img src="/uploads/second.png">'));
  page.closeFromViewer();
  page.picture('https://images.example.test/standalone.png');
  assert.deepEqual(page.pictureUrls, ['https://images.example.test/standalone.png']);
  assert.equal(page.pictureInitialIndex, 0);
  page.closeFromViewer();
  const captures = page.scroller.captures;
  page.picture('javascript:alert(1)', imagePost(3, '<img src="/uploads/ignored.png">'));
  assert.equal(page.showPicture, false);
  assert.equal(page.scroller.captures, captures, 'A rejected click must not capture or disturb the reader position.');
  assert.ok(page.error.length > 0);
});

test('opening captures the exact reader offset and both close paths restore it after layout without a reload', () => {
  for (const closePath of ['closeFromViewer', 'backFromViewer']) {
    const { page, timers, reads, layout } = readerRuntime();
    page.scroller.offset.yOffset = 2468.5;
    page.picture('/uploads/read.png', imagePost(8, '<img src="/uploads/read.png">'));
    assert.equal(page.pictureScrollOffset, 2468.5);
    page.pictureVisibilityChanged();
    // Simulate the larger image-overlay viewport clipping the retained List's
    // maximum offset near its end, before the title bar becomes visible again.
    page.scroller.offset.yOffset = 2412.5;
    const consumed = page[closePath]();
    if (closePath === 'backFromViewer') { assert.equal(consumed, true); }
    assert.equal(page.showPicture, false);
    page.pictureVisibilityChanged();
    assert.equal(timers.at(-1).delay, 30);
    assert.deepEqual(page.scroller.restores, [], 'Position restoration must wait for the title-bar layout.');
    layout();
    assert.deepEqual(page.scroller.restores, [{ xOffset: 0, yOffset: 2468.5, animation: false }]);
    assert.equal(page.scroller.offset.yOffset, 2468.5);
    assert.deepEqual(reads, [], 'Closing an image must not reload or reposition by a numbered floor.');
    assert.deepEqual(page.scroller.indexCalls, []);
    assert.equal(page.backFromViewer(), false, 'A second Back must use the normal topic navigation.');
  }
});

test('a pending close restoration cannot scroll a newly opened viewer or a hidden reader', () => {
  for (const interruption of ['reopen', 'hide']) {
    const { page, layout } = readerRuntime();
    page.scroller.offset.yOffset = 100;
    page.picture('/uploads/first.png');
    page.closeFromViewer();
    page.pictureVisibilityChanged();
    if (interruption === 'reopen') { page.picture('/uploads/second.png'); }
    else { page.hidden = true; }
    layout();
    assert.deepEqual(page.scroller.restores, []);
  }
});

test('account change clears the private floor gallery and saved offset before reloading for the new account', () => {
  const { page, session, reads, layout } = readerRuntime();
  page.entered = true;
  page.currentNumber = 8;
  page.scroller.offset.yOffset = 900;
  page.picture('/uploads/private-b.png', imagePost(8,
    '<img src="/uploads/private-a.png"><img src="/uploads/private-b.png">'));
  assert.equal(page.pictureInitialIndex, 1);
  session.user = { id: 9 };
  session.revision++;
  // ArkUI normally invokes this production monitor for the observed revision.
  page.accountChanged();
  assert.equal(page.showPicture, false);
  assert.equal(page.pictureUrl, '');
  assert.deepEqual(page.pictureUrls, []);
  assert.equal(page.pictureInitialIndex, 0);
  assert.equal(page.pictureScrollOffset, 0);
  assert.deepEqual(page.posts, []);
  assert.equal(page.topic, undefined);
  assert.equal(page.topicOwnerId, 0);
  assert.deepEqual(reads, [8]);
  page.pictureVisibilityChanged();
  layout();
  assert.deepEqual(page.scroller.restores, [{ xOffset: 0, yOffset: 0, animation: false }],
    'Account changes must not restore the prior account\'s private reading offset.');
});

test('stable floor rows update collapse, expansion and reactions in place without rekeying local input state', () => {
  const productionKey = /\}, \(row: TopicTreeRow\): string => ([^\n]+)\)/.exec(topicSource);
  assert.ok(productionKey, 'The production LazyForEach row key must remain extractable.');
  const { TopicRowsSource, topicTreeRows, rowKey } = load(declarations +
    '\nexport { TopicRowsSource };\n' +
    `export const rowKey = (row: TopicTreeRow): string => ${productionKey[1]};\n`);
  const data = new TopicRowsSource();
  let reloads = 0;
  data.registerDataChangeListener({ onDataReloaded() { reloads++; } });
  const root = { ...imagePost(2, '<p>root</p>'), replyCount: 2, reactions: [] };
  const posts = [imagePost(1, '<p>original</p>'), root,
    { ...imagePost(3, '<p>child A</p>'), replyToPostNumber: 2 },
    { ...imagePost(4, '<p>child B</p>'), replyToPostNumber: 2 }];

  data.update(topicTreeRows(posts, [2], [], true));
  const retained = data.getData(1);
  const retainedKey = rowKey(retained);
  // A component's local input belongs to its stable LazyForEach key. This
  // checks the data/key contract; native @Local rendering is verified on-device.
  const localInput = new Map([[retainedKey, { boostDraft: '未发送的简评' }]]);
  assert.equal(data.totalCount(), 4);
  assert.equal(retained.lastInGroup, false);
  assert.equal(retained.shownReplies, 2);

  data.update(topicTreeRows(posts, [2], [2], true));
  assert.strictEqual(data.getData(1), retained, 'Collapse must update the cached row, not replace its identity.');
  assert.equal(data.totalCount(), 2);
  assert.equal(retained.lastInGroup, true, 'The old row reference must now expose the expand control.');
  assert.equal(retained.shownReplies, 0);
  assert.equal(retained.loadedReplies, 2);
  assert.equal(rowKey(retained), retainedKey);

  data.update(topicTreeRows(posts, [2], [], true));
  assert.strictEqual(data.getData(1), retained);
  assert.equal(data.totalCount(), 4);
  assert.equal(retained.lastInGroup, false);
  assert.equal(retained.shownReplies, 2);
  assert.equal(retained.loadedReplies, 2);

  const reacted = { ...root, reactions: [{ id: 'heart', count: 1 }],
    currentUserReaction: { id: 'heart', canUndo: true } };
  data.update(topicTreeRows([posts[0], reacted, posts[2], posts[3]], [2], [], true));
  assert.strictEqual(data.getData(1), retained, 'Updating the post must preserve the observed row object.');
  assert.strictEqual(retained.post, reacted, 'The retained row must expose the newly returned post/reaction data.');
  assert.equal(retained.post.reactions[0].count, 1);
  assert.equal(rowKey(retained), retainedKey, 'Reaction updates must not remount the floor by changing its key.');
  assert.equal(localInput.get(rowKey(retained)).boostDraft, '未发送的简评');
  assert.equal(reloads, 4);
});

function endedTopic(page) {
  page.topic = { postStream: { stream: [1, 2] }, canReply: true, closed: false, archived: false };
  page.posts = [imagePost(1, '<p>original</p>'), imagePost(2, '<p>tail</p>')];
  page.sliceEnd = 1;
  page.consumed = [1, 2];
  page.scroller.offset.yOffset = 800;
}

test('reader toolbar thresholds use traveled distance from the negative title-aware list origin', () => {
  for (const topInset of [0, 38.85, 56]) {
    const { page } = readerRuntime();
    page.topInset = topInset;
    const nativeStart = -(topInset + 56);
    page.scroller.offset.yOffset = nativeStart + 2;
    page.readScroll(20, ScrollState.Scroll, ScrollSource.DRAG);
    assert.equal(page.toolbarExpanded, true);
    page.scroller.offset.yOffset = nativeStart + 22;
    assert.ok(page.scroller.offset.yOffset < 0, 'A moved list may legitimately retain a negative native offset.');
    page.readScroll(12, ScrollState.Scroll, ScrollSource.DRAG);
    assert.equal(page.toolbarExpanded, false, '32 vp of forward reading must collapse even before native offset reaches zero.');

    page.scroller.offset.yOffset = nativeStart + 54;
    page.readScroll(-8, ScrollState.Scroll, ScrollSource.DRAG);
    assert.equal(page.toolbarExpanded, false);
    page.scroller.offset.yOffset = nativeStart + 46;
    page.readScroll(-8, ScrollState.Scroll, ScrollSource.DRAG);
    assert.equal(page.toolbarExpanded, true, '16 vp of reverse reading must restore the controls.');

    page.toolbarExpanded = false;
    page.scroller.offset.yOffset = nativeStart;
    page.readScroll(-1, ScrollState.Scroll, ScrollSource.DRAG);
    assert.equal(page.toolbarExpanded, true, 'Returning to the actual negative origin must reveal the controls.');
  }
});

test('end feedback requires a new upward DRAG after the true topic end, never arrival, FLING or a programmatic scroll', () => {
  const { page, timers, animations } = readerRuntime();
  endedTopic(page);
  assert.equal(page.topicEnded, true);
  page.readScroll(80, ScrollState.Scroll, ScrollSource.DRAG);
  page.scroller.atEnd = true;
  page.settleReaderScroll();
  assert.equal(page.endFeedbackProgress, 0, 'First arrival at the last item is not an extra upward pull.');
  assert.equal(page.endHintTimer, 0);
  for (const [state, source] of [
    [ScrollState.Scroll, ScrollSource.SCROLLER], [ScrollState.Scroll, ScrollSource.SCROLLER_ANIMATION],
    [ScrollState.Scroll, ScrollSource.FLING], [ScrollState.Fling, ScrollSource.FLING],
    [ScrollState.Fling, ScrollSource.DRAG], [ScrollState.Scroll, ScrollSource.OTHER_USER_INPUT]
  ]) {
    page.readScroll(40, state, source);
    assert.equal(page.endFeedbackProgress, 0);
    assert.equal(page.endHintTimer, 0);
  }
  page.readScroll(16, ScrollState.Scroll, ScrollSource.DRAG);
  assert.equal(page.endFeedbackProgress, 0.25);
  page.readScroll(48, ScrollState.Scroll, ScrollSource.DRAG);
  assert.equal(page.endFeedbackProgress, 1);
  page.settleReaderScroll();
  assert.equal(timers.at(-1).delay, 3200);
  assert.ok(animations.length > 0);
  page.readScroll(-1, ScrollState.Scroll, ScrollSource.DRAG);
  assert.equal(page.endFeedbackProgress, 0, 'Reading upwards dismisses the hint and its timer.');
  assert.equal(page.endHintTimer, 0);
  assert.deepEqual(timers, []);

  for (const preventEnd of [
    reader => { reader.topic = undefined; },
    reader => { reader.posts = []; },
    reader => { reader.topic.postStream.stream.push(3); },
    reader => { reader.loading = true; },
    reader => { reader.error = 'fixture read failure'; }
  ]) {
    const { page: reader } = readerRuntime();
    endedTopic(reader);
    reader.scroller.atEnd = true;
    preventEnd(reader);
    assert.equal(reader.topicEnded, false);
    reader.readScroll(64, ScrollState.Scroll, ScrollSource.DRAG);
    assert.equal(reader.endFeedbackProgress, 0);
    assert.equal(reader.endHintTimer, 0);
  }
});

test('return to top reloads the initial slice when only a retained root remains, otherwise scrolls to the exact origin', () => {
  const { page, reads } = readerRuntime();
  endedTopic(page);
  page.sliceStart = 30;
  page.currentNumber = 48;
  page.posts = [imagePost(1, '<p>retained root</p>'), imagePost(48, '<p>tail</p>')];
  page.backToTopicTop();
  assert.deepEqual(reads, [1], 'A retained original post does not supply its omitted first-page replies.');
  assert.deepEqual(page.scroller.restores, [], 'The tail window must reload before positioning the reader.');
  assert.deepEqual(page.scroller.edgeCalls, [], 'An edge jump cannot replace the missing initial slice.');

  for (const [topInset, reduceMotion] of [[0, false], [0, true], [38.85, false], [38.85, true], [56, false], [56, true]]) {
    const { page: head, reads: headReads } = readerRuntime();
    endedTopic(head);
    head.topInset = topInset;
    head.appearance.reduceMotion = reduceMotion;
    head.sliceStart = 0;
    head.currentNumber = 2;
    head.highlightedId = 2;
    head.backToTopicTop();
    assert.deepEqual(headReads, []);
    assert.equal(head.currentNumber, 1);
    assert.equal(head.highlightedId, 0);
    assert.deepEqual(head.scroller.restores, [], 'A numeric zero jump is not the title-aware list origin.');
    assert.equal(head.scroller.edgeCalls.length, 1);
    const edge = head.scroller.edgeCalls[0];
    assert.equal(edge[0], 'top');
    if (reduceMotion) { assert.equal(edge.length, 1, 'Reduced motion uses the native immediate edge jump without velocity.'); }
    else { assert.deepEqual(edge[1], { velocity: 1200 }, 'Normal motion returns smoothly to the true native edge.'); }
  }
});

test('leaving the reader, opening an image and switching accounts cancel the end-hint timer and clear feedback', () => {
  for (const leave of ['navigation', 'picture', 'account']) {
    const { page, session, timers, cancelledTimers, layout } = readerRuntime();
    endedTopic(page);
    page.scroller.atEnd = true;
    page.readScroll(32, ScrollState.Scroll, ScrollSource.DRAG);
    page.settleReaderScroll();
    const pendingTimer = page.endHintTimer;
    assert.ok(pendingTimer > 0);
    assert.ok(timers.some(timer => timer.id === pendingTimer));
    if (leave === 'navigation') { page.hideFromNavigation(); assert.equal(page.hidden, true); }
    else if (leave === 'picture') { page.picture('/uploads/fullscreen.png'); assert.equal(page.showPicture, true); }
    else {
      session.user = { id: 9 };
      session.revision++;
      page.accountChanged();
      assert.equal(page.toolbarExpanded, true);
    }
    assert.equal(page.endHintTimer, 0);
    assert.equal(page.endFeedbackProgress, 0);
    assert.equal(page.endPullDistance, 0);
    assert.ok(cancelledTimers.includes(pendingTimer));
    assert.ok(!timers.some(timer => timer.id === pendingTimer));
    layout();
    assert.equal(page.endFeedbackProgress, 0, 'A cancelled callback must not revive a hidden or former-account hint.');
  }
});

const { TopicPins } = load(source('services/TopicPins').replace(/^import .*;\n/gm, ''));
function localPins() {
  const values = new Map();
  const storage = {
    get: async (key, fallback) => values.get(key) ?? fallback,
    put: async (key, value) => { values.set(key, value); },
    flush: async () => {}
  };
  return { values, storage, pins: new TopicPins(async () => storage) };
}

test('pin from the actual reader, scroll in threaded order, hide, reopen from disk and unpin', async () => {
  const { page, session } = readerRuntime();
  const { pins, values, storage } = localPins();
  await pins.load(7);
  Object.assign(page, { pins, topicId: 100, topicOwnerId: 7, entered: true, showTopicOptions: true,
    topic: { id: 100, title: '长帖', postStream: { stream: [1, 23, 12] } },
    rows: [1, 23, 12].map(id => ({ post: imagePost(id, 'mock body must not persist') })) });
  await page.togglePin();
  assert.equal(page.showTopicOptions, false);
  assert.equal(page.pinned, true);
  assert.deepEqual(pins.entries, [{ id: 100, title: '长帖', floor: 1 }]);
  page.nativeIndexChanged(0, 4, 3);
  page.settleReaderScroll();
  await pins.load(7);
  assert.equal(pins.entries[0].floor, 23);
  page.nativeIndexChanged(0, 4, 4);
  page.hideFromNavigation();
  await pins.load(7);
  assert.deepEqual(JSON.parse(values.get('pins_7')), [{ id: 100, title: '长帖', floor: 12 }]);
  page.pins = new TopicPins(async () => storage);
  await page.pins.load(7);
  assert.equal(page.pins.find(7, 100).floor, 12);
  page.hidden = false;
  session.user = { id: 8 };
  assert.equal(page.pinned, false);
  await page.togglePin();
  assert.equal(page.pins.find(7, 100).floor, 12);
  session.user = { id: 7 };
  await page.togglePin();
  assert.equal(page.pinned, false);
  assert.equal(values.get('pins_7'), '[]');
});

test('leaving while owner pins are still loading retains the final visible floor without creating another pin', async () => {
  for (const existing of [true, false]) {
    const { page } = readerRuntime();
    const { values, storage } = localPins();
    const gate = Promise.withResolvers();
    const pins = new TopicPins(() => gate.promise);
    const saved = [{ id: existing ? 100 : 200, title: '旧标题', floor: 3 }];
    values.set('pins_7', JSON.stringify(saved));
    const loading = pins.load(7);
    Object.assign(page, { pins, topicId: 100, topicOwnerId: 7, entered: true, currentNumber: 23,
      topic: { id: 100, title: '当前标题' }, rows: [23, 24].map(id => ({ post: imagePost(id, 'mock') })) });
    page.settleReaderScroll();
    page.currentNumber = 24;
    page.hideFromNavigation();
    gate.resolve(storage);
    await loading;
    await pins.load(7);
    assert.deepEqual(JSON.parse(values.get('pins_7')), existing ? [{ id: 100, title: '当前标题', floor: 24 }] : saved);
  }
});

test('a late initial pin read must not apply the former reader offset or title to a different owner', async () => {
  const { page, session } = readerRuntime();
  const { values, storage } = localPins();
  const gate = Promise.withResolvers();
  const pins = new TopicPins(() => gate.promise);
  const old = [{ id: 100, title: 'A', floor: 2 }];
  const other = [{ id: 100, title: 'B', floor: 8 }];
  values.set('pins_7', JSON.stringify(old));
  values.set('pins_9', JSON.stringify(other));
  void pins.load(7);
  Object.assign(page, { pins, topicId: 100, topicOwnerId: 7, entered: true, currentNumber: 23,
    topic: { id: 100, title: '旧账号' }, rows: [{ post: imagePost(23, 'mock') }] });
  page.hideFromNavigation();
  session.user = { id: 9 };
  page.accountChanged();
  gate.resolve(storage);
  await pins.load(9);
  assert.deepEqual(pins.entries, other);
  assert.deepEqual(JSON.parse(values.get('pins_9')), other);
  assert.deepEqual(JSON.parse(values.get('pins_7')), old);
});

test('switching account closes the old reader sharing state even if its dismiss callback is delayed', () => {
  const { page, session } = readerRuntime();
  Object.assign(page, { topicOwnerId: 7, topicId: 100, topic: { id: 100 }, sharingPanelOpen: true });
  session.user = { id: 9 };
  page.accountChanged();
  assert.equal(page.sharingPanelOpen, false);
});

test('missing targets, pending jumps and unconfirmed sessions do not overwrite a saved floor', async () => {
  const { pins } = localPins();
  const { page, session } = readerRuntime();
  await pins.load(7);
  await pins.setPinned(7, { id: 100, title: '追更', floor: 23 }, true);
  Object.assign(page, { pins, topicId: 100, topicOwnerId: 7, entered: true,
    topic: { id: 100, title: '追更' }, rows: [{ post: imagePost(1, '') }], currentNumber: 5 });
  page.savePinnedFloor();
  page.currentNumber = 1;
  page.pendingNumber = 23;
  page.savePinnedFloor();
  page.pendingNumber = 0;
  session.lastError = 'fixture';
  page.savePinnedFloor();
  await pins.load(7);
  assert.equal(pins.entries[0].floor, 23);
  session.lastError = '';
  page.foreground = false;
  page.readingVisibilityChanged();
  await pins.load(7);
  assert.equal(pins.entries[0].floor, 1);
});

test('account changes clear pins immediately, even while the old owner is writing', async () => {
  const { pins, values, storage } = localPins();
  await pins.load(7);
  const gate = Promise.withResolvers();
  storage.flush = () => gate.promise;
  const old = pins.setPinned(7, { id: 42, title: 'A', floor: 4 }, true);
  const switched = pins.load(8);
  assert.deepEqual(pins.entries, []);
  assert.equal(pins.ready, false);
  gate.resolve();
  await Promise.all([old, switched]);
  assert.equal(pins.ownerId, 8);
  assert.deepEqual(pins.entries, []);
  await pins.setPinned(7, { id: 42, title: 'late', floor: 8 }, true);
  await pins.setPinned(8, { id: 42, title: 'B', floor: 9 }, true);
  await pins.load(0);
  assert.deepEqual(pins.entries, []);
  await pins.setPinned(0, { id: 42, title: 'Guest', floor: 1 }, true);
  assert.deepEqual([7, 8, 0].map(owner => JSON.parse(values.get('pins_' + owner))[0].title), ['A', 'B', 'Guest']);
  await pins.load(7);
  assert.equal(pins.find(7, 42).floor, 4);
});

test('ordered progress updates cannot revive a removed pin, failed persistence leaves no false success', async () => {
  const { pins, storage, values } = localPins();
  await pins.load(7);
  const pin = { id: 3, title: '精简', floor: 1 };
  storage.flush = async () => { throw new Error('disk full'); };
  await pins.setPinned(7, pin, true);
  assert.match(pins.error, /失败/);
  assert.equal(pins.busy, false);
  assert.deepEqual(pins.entries, []);
  assert.equal(values.get('pins_7'), '[]');
  storage.flush = async () => {};
  await pins.setPinned(7, pin, true);
  await Promise.all([
    pins.rememberFloor(7, { ...pin, floor: 2 }),
    pins.setPinned(7, pin, false),
    pins.rememberFloor(7, { ...pin, floor: 3 })
  ]);
  assert.equal(pins.error, '');
  assert.deepEqual(pins.entries, []);
  assert.equal(values.get('pins_7'), '[]');
});

test('invalid pin storage is retryable, malformed rows drop out, a full list never silently evicts a topic', async () => {
  const { pins, values } = localPins();
  values.set('pins_7', 'not-json');
  await pins.load(7);
  assert.equal(pins.ready, false);
  assert.match(pins.error, /读取/);
  assert.equal(values.get('pins_7'), 'not-json');
  const pin = { id: 1, title: '保留', floor: 2 };
  values.set('pins_7', JSON.stringify([null, pin, pin, { ...pin, id: -1 }, { ...pin, floor: 1.5 },
    { ...pin, id: 2, title: '  ' }]));
  await pins.load(7);
  assert.deepEqual(pins.entries, [pin]);
  for (let id = 2; id <= 41; ++id) { await pins.setPinned(7, { ...pin, id }, true); }
  assert.equal(pins.entries.length, 40);
  assert.match(pins.error, /已满/);
  assert.deepEqual(pins.find(7, 1), pin);
  assert.equal(pins.find(7, 41), undefined);
});

test('only deliberate scrolling releases a missing target and resumes at the visible threaded row', async () => {
  const { pins } = localPins();
  const { page } = readerRuntime();
  await pins.load(7);
  await pins.setPinned(7, { id: 100, title: '追更', floor: 23 }, true);
  const posts = [1, 21, 24].map(id => imagePost(id, 'mock'));
  Object.assign(page, { pins, topicId: 100, topicOwnerId: 7, entered: true, pendingNumber: 23,
    topic: { id: 100, title: '追更', postStream: { stream: [1, 21, 24] } },
    posts, rows: posts.map(post => ({ post })) });
  page.nativeIndexChanged(0, 4, 3);
  page.readScroll(12, ScrollState.Scroll, ScrollSource.SCROLLER);
  page.settleReaderScroll();
  await pins.load(7);
  assert.equal(page.pendingNumber, 23);
  assert.equal(pins.entries[0].floor, 23);
  page.readScroll(12, ScrollState.Scroll, ScrollSource.DRAG);
  page.settleReaderScroll();
  await pins.load(7);
  assert.equal(page.pendingNumber, 0);
  assert.equal(page.currentNumber, 21);
  assert.equal(pins.entries[0].floor, 21);
});

test('author index opens a loaded reply inside a collapsed branch without a remote read', () => {
  const { page, reads, layout } = readerRuntime();
  const post = (number, username, cooked, parent = 0) => ({
    ...imagePost(number, cooked), username, replyToPostNumber: parent
  });
  const posts = [
    post(1, 'Author', '<p>首楼</p>'),
    post(2, 'other', '他人'),
    post(9, 'AUTHOR', '<p><img src="local"/></p>'),
    post(5, 'author', '<aside class="quote"><p>引用文字</p></aside><p>楼主 &amp; 回复</p>', 2),
    post(12, 'others', '<p>不能凭昵称匹配</p>')
  ];
  posts[4].displayName = 'Author';
  Object.assign(page, { topicOwnerId: 7, topicId: 100, entered: true, posts,
    topic: { id: 100, postStream: { stream: [1, 2, 5, 9, 12] } }, collapsed: [2] });
  page.rebuild();
  assert.ok(!page.rows.some(row => row.post.id === 5));
  assert.deepEqual(page.authorReplies, []);
  page.openFloorNavigation();
  assert.deepEqual(page.authorReplies, [
    { id: 5, number: 5, text: '楼主 & 回复' }, { id: 9, number: 9, text: '图片' }
  ]);
  assert.deepEqual(posts.map(post => post.id), [1, 2, 9, 5, 12]);
  page.locateAuthorReply(5);
  layout();
  assert.equal(page.showJump, false);
  assert.equal(page.currentNumber, 5);
  assert.equal(page.highlightedId, 5);
  assert.equal(page.collapsed.includes(2), false);
  assert.ok(page.rows.some(row => row.post.id === 5));
  assert.deepEqual(reads, []);
});

test('author index fails closed when there is no primary author or a stale, busy or cross-account tap', () => {
  const { page, reads, session } = readerRuntime();
  const reply = { ...imagePost(4, '实际回复'), username: 'owner' };
  const main = { ...imagePost(1, '首楼'), username: 'owner' };
  Object.assign(page, { topicOwnerId: 7, topicId: 100, showJump: true, posts: [reply] });
  assert.deepEqual(page.authorReplies, []);
  page.posts = [main, reply];
  page.loading = true;
  page.locateAuthorReply(4);
  page.loading = false;
  session.user = { id: 9 };
  assert.deepEqual(page.authorReplies, []);
  page.locateAuthorReply(4);
  session.user = { id: 7 };
  page.posts = [main];
  page.locateAuthorReply(4);
  assert.equal(page.showJump, true);
  assert.equal(page.pendingNumber, 0);
  assert.deepEqual(reads, []);
});

async function openPinnedReader(floors, stream = floors) {
  const rt = readerRuntime();
  const { page, api, layout, productionReload } = rt;
  const { pins, values } = localPins();
  await pins.load(7);
  await pins.setPinned(7, { id: 100, floor: 23, title: '追更' }, true);
  const opened = [];
  let loading;
  api.fetchTopic = async (id, number) => {
    opened.push(number);
    return { id, title: '追更', postStream: { stream, posts: floors.map(i => imagePost(i, 'mock')) } };
  };
  page.reload = number => { loading = productionReload(number); return loading; };
  const settle = async () => { await loading; layout(); await pins.load(rt.session.user?.id ?? 0); };
  Object.assign(page, { topicId: 100, pins, postNumber: 23, foreground: true });
  page.showFromNavigation();
  await settle();
  return { ...rt, pins, values, opened, settle };
}

test('returning from a profile or refreshing the same session preserves an unresolved pinned floor', async () => {
  const { page, pins, opened, settle, session } = await openPinnedReader([1, 21, 24]);
  assert.equal(page.pendingNumber, 23);
  page.hideFromNavigation();
  page.showFromNavigation();
  await settle();
  session.revision++;
  page.accountChanged();
  await settle();
  page.hideFromNavigation();
  await pins.load(7);
  assert.deepEqual(opened, [23, 23, 23]);
  assert.equal(pins.find(7, 100).floor, 23);
});

test('switching accounts resumes the new owner’s pin in visible and hidden readers, including guest fallback', async () => {
  for (const hidden of [false, true]) {
    const { page, session, pins, values, opened, settle } = await openPinnedReader([1, 4, 23]);
    values.set('pins_8', JSON.stringify([{ id: 100, floor: 4, title: '追更' }]));
    if (hidden) page.hideFromNavigation();
    session.user = { id: 8 };
    session.revision++;
    page.accountChanged();
    if (hidden) page.showFromNavigation();
    await settle();
    assert.equal(page.currentNumber, 4);
    page.hideFromNavigation();
    await pins.load(8);
    assert.equal(pins.find(8, 100).floor, 4);
    assert.equal(JSON.parse(values.get('pins_7'))[0].floor, 23);
    session.user = undefined;
    session.revision++;
    page.accountChanged();
    page.showFromNavigation();
    await settle();
    assert.deepEqual(opened, [23, 4, 1]);
    assert.equal(page.currentNumber, 1);
    assert.deepEqual(pins.entries, []);
  }
});

test('leaving a deleted target by scrolling unlocks pagination and end detection without hiding other errors', async () => {
  const { page, pins, api } = await openPinnedReader([1, 21, 24], [1, 21, 24, 25]);
  assert.match(page.error, /第 23 楼/);
  page.nativeIndexChanged(0, 4, 3);
  page.readScroll(12, ScrollState.Scroll, ScrollSource.DRAG);
  page.settleReaderScroll();
  await pins.load(7);
  assert.equal(pins.find(7, 100).floor, 21);
  assert.equal(page.error, '');
  assert.deepEqual(page.nextIds, [25]);
  api.fetchPosts = async () => [imagePost(25, 'mock')];
  await page.loadSlice(false);
  assert.deepEqual(page.nextIds, []);
  assert.equal(page.topicEnded, true);
  page.pendingNumber = 23;
  page.error = 'unrelated error';
  page.nativeIndexChanged(0, 4, 3);
  page.readScroll(12, ScrollState.Scroll, ScrollSource.DRAG);
  assert.equal(page.error, 'unrelated error');
});

function jumpToFourthChild({ y = 12, inset = 0, height = 227 } = {}) {
  const { page, layout, reads, session } = readerRuntime();
  const posts = [imagePost(1, 'main'), imagePost(2, 'parent'),
    ...[3, 4, 5, 7].map(n => ({ ...imagePost(n, 'reply'), replyToPostNumber: 2 }))];
  for (const p of posts) p.username = [1, 7].includes(p.id) ? 'owner' : 'reader';
  Object.assign(page, { topicOwnerId: 7, topicId: 100, entered: true, posts, topInset: inset,
    topic: { id: 100, postStream: { stream: posts.map(p => p.id) } } });
  const measured = [], moves = [];
  page.scroller.getItemRect = index => { measured.push(index); return { x: 0, y, width: 320, height }; };
  page.scroller.scrollBy = (x, dy) => moves.push([x, dy]);
  page.rebuild();
  assert.ok(!page.rows.some(row => row.post.id === 7));
  page.openFloorNavigation();
  page.locateAuthorReply(7);
  layout();
  assert.deepEqual(page.scroller.indexCalls, [[7, false, 'start']]);
  assert.equal(page.currentNumber, 7);
  assert.equal(page.highlightedId, 7);
  assert.deepEqual(reads, []);
  return { page, measured, moves, session };
}

test('an expanded author reply clears the header once using the actual list rectangle', () => {
  for (const [y, inset, dy] of [[12, 0, -44], [-12, 0, -68], [31, 24, -49]]) {
    const { page, measured, moves } = jumpToFourthChild({ y, inset });
    page.postVisibilityChanged(5, true);
    page.postVisibilityChanged(7, false);
    assert.deepEqual(measured, []);
    page.postVisibilityChanged(7, true);
    page.postVisibilityChanged(7, true);
    assert.deepEqual(measured, [7]);
    assert.deepEqual(moves, [[0, dy]]);
    assert.equal(page.currentNumber, 7);
    assert.equal(page.highlightedId, 7);
  }
});

test('visible, end-clamped and invalid reply rectangles do not move the reader', () => {
  for (const rect of [{ y: 56 }, { y: 112 }, { y: 55.8 }, { y: NaN }, { height: 0 }]) {
    const { page, moves } = jumpToFourthChild(rect);
    page.postVisibilityChanged(7, true);
    assert.deepEqual(moves, []);
  }
  const { page, moves } = jumpToFourthChild();
  page.scroller.getItemRect = () => { throw new Error('detached'); };
  assert.doesNotThrow(() => page.postVisibilityChanged(7, true));
  assert.deepEqual(moves, []);
});

test('manual scrolling, navigation, rebuild or identity change cancels pending reply alignment', () => {
  for (const interrupt of [
    page => page.readScroll(12, ScrollState.Scroll, ScrollSource.DRAG),
    page => page.hideFromNavigation(),
    page => page.rebuild(),
    page => { page.foreground = false; },
    page => { page.readerCovered = true; },
    page => { page.highlightedId = 99; },
    (_page, session) => { session.user = { id: 9 }; }
  ]) {
    const { page, moves, session } = jumpToFourthChild();
    interrupt(page, session);
    page.postVisibilityChanged(7, true);
    assert.deepEqual(moves, []);
  }
});

test('a later top-level jump cannot be moved by the previous nested reply', () => {
  const { page, measured, moves } = jumpToFourthChild();
  page.pendingNumber = 2;
  page.locatePending();
  page.postVisibilityChanged(7, true);
  page.postVisibilityChanged(2, true);
  assert.deepEqual(measured, []);
  assert.deepEqual(moves, []);
  assert.equal(page.currentNumber, 2);
});

function queuedAuthorJumps() {
  const rt = readerRuntime();
  const posts = [1, 2, 3, 4, 5, 7, 12].map(n => ({
    ...imagePost(n, 'reply'), username: [1, 7, 12].includes(n) ? 'owner' : 'reader',
    replyToPostNumber: n > 2 && n <= 7 ? 2 : 0
  }));
  const { page } = rt;
  Object.assign(page, { topicOwnerId: 7, topicId: 100, entered: true, posts,
    topic: { id: 100, postStream: { stream: posts.map(p => p.id) } } });
  page.rebuild();
  const go = n => { page.openFloorNavigation(); page.locateAuthorReply(n); };
  return { ...rt, go };
}

test('dragging before the layout callback cancels the queued jump and its correction', () => {
  const { page, go, layout } = queuedAuthorJumps();
  const moves = [];
  page.scroller.getItemRect = () => ({ y: 12, height: 227 });
  page.scroller.scrollBy = (x, y) => moves.push([x, y]);
  go(7);
  page.nativeIndexChanged(2, 5, 3);
  page.readScroll(12, ScrollState.Scroll, ScrollSource.DRAG);
  layout();
  page.postVisibilityChanged(7, true);
  assert.equal(page.currentNumber, 2);
  assert.equal(page.pendingNumber, 0);
  assert.deepEqual(page.scroller.indexCalls, []);
  assert.deepEqual(moves, []);
});

test('each layout callback owns its jump, including consecutive requests for the same floor', () => {
  for (const target of [12, 7]) {
    const { page, go, timers } = queuedAuthorJumps();
    go(7);
    const old = timers.shift();
    go(target);
    const fresh = timers.shift();
    old.callback();
    assert.deepEqual(page.scroller.indexCalls, []);
    assert.equal(page.pendingNumber, target);
    fresh.callback();
    assert.equal(page.currentNumber, target);
    assert.deepEqual(page.scroller.indexCalls, [[target === 7 ? 7 : 8, false, 'start']]);
  }
});

test('zero movement and programmatic scrolling preserve the queued jump', () => {
  const { page, go, layout } = queuedAuthorJumps();
  go(7);
  page.nativeIndexChanged(2, 5, 3);
  page.readScroll(0, ScrollState.Scroll, ScrollSource.DRAG);
  page.readScroll(12, ScrollState.Scroll, ScrollSource.SCROLLER);
  layout();
  assert.equal(page.currentNumber, 7);
  assert.deepEqual(page.scroller.indexCalls, [[7, false, 'start']]);
});

test('latest replies keeps the reading window if the tail has no readable reply', async () => {
  for (const result of [[], [imagePost(1, 'root')]]) {
    const { page, api, messages } = readerRuntime();
    const posts = [imagePost(1, 'root'), imagePost(7, 'current')];
    Object.assign(page, { posts, topicId: 100, entered: true, topicOwnerId: 7, currentNumber: 7,
      highlightedId: 7, sliceStart: 0, sliceEnd: 1, consumed: [1, 7],
      topic: { id: 100, postStream: { posts, stream: [1, 7, 85] } } });
    page.rebuild();
    api.fetchPosts = async () => result;
    await page.tail();
    assert.deepEqual(page.rows.map(r => r.post.postNumber), [1, 7]);
    assert.deepEqual(page.consumed, [1, 7]);
    assert.equal(page.sliceEnd, 1);
    assert.equal(page.currentNumber, 7);
    assert.equal(page.highlightedId, 7);
    assert.equal(page.loading, false);
    assert.ok(messages.length > 0);
  }
});

async function resizedReader() {
  const { page, session, reads } = readerRuntime();
  const { pins, storage } = localPins();
  await pins.load(7);
  await pins.setPinned(7, { id: 100, floor: 7, title: 'Pinned' }, true);
  const posts = [1, 7, 10, 12, 13, 14].map(n => imagePost(n, 'body'));
  Object.assign(page, { pins, entered: true, topicOwnerId: 7, topicId: 100, posts,
    topic: { id: 100, title: 'Pinned', postStream: { posts, stream: posts.map(p => p.id) } },
    rows: posts.map(post => ({ post, depth: 0 })) });
  page.nativeIndexChanged(3, 7, 6);
  page.readScroll(12, ScrollState.Scroll, ScrollSource.DRAG);
  page.settleReaderScroll();
  await pins.load(7);
  assert.equal(page.currentNumber, 13);
  assert.equal(pins.find(7, 100).floor, 13);
  page.scroller.getItemRect = () => ({ y: 340, width: 720, height: 190 });
  const resize = (width = 900, height = 360) => {
    // Observed order in Previewer: the List announces the new center before onSizeChange.
    page.nativeIndexChanged(4, 6, 4);
    page.readerViewportChanged({ width: 360, height: 700 }, { width, height });
  };
  return { page, session, pins, storage, reads, resize };
}

test('resize: a landscape return reopens the settled pin instead of the reflow center', async () => {
  const { page, storage, reads, resize } = await resizedReader();
  resize();
  page.hideFromNavigation();
  await page.pins.load(7);
  const reopened = new TopicPins(async () => storage);
  await reopened.load(7);
  assert.equal(reopened.find(7, 100).floor, 13);
  assert.deepEqual(page.scroller.indexCalls, [[6, false, 'start']]);
  assert.deepEqual(reads, []);
});

test('resize: a visible floor stays put, then real input releases it', async () => {
  const { page, resize } = await resizedReader();
  page.scroller.getItemRect = () => ({ y: 140, height: 210, width: 720 });
  resize(1080, 700);
  assert.equal(page.currentNumber, 13);
  assert.deepEqual(page.scroller.indexCalls, []);
  page.nativeIndexChanged(3, 7, 5);
  page.readerViewportChanged({ width: 1080, height: 700 }, { width: 320, height: 700 });
  assert.equal(page.currentNumber, 13);
  page.readScroll(0, ScrollState.Scroll, ScrollSource.DRAG);
  assert.equal(page.currentNumber, 13);
  page.readScroll(-5, ScrollState.Scroll, ScrollSource.DRAG);
  assert.equal(page.currentNumber, 12);
});

test('resize: detached, covered, stale, pending and moving readers never force a new scroll', async () => {
  for (const change of [
    page => { page.hidden = true; }, page => { page.showPicture = true; },
    page => { page.readerCovered = true; }, page => { page.foreground = false; },
    page => { page.pendingNumber = 23; }, page => { page.scroller.getItemRect = () => { throw Error('detached'); }; },
    (_, session) => { session.user = { id: 8 }; },
    page => page.readScroll(8, ScrollState.Scroll, ScrollSource.DRAG)
  ]) {
    const { page, session, resize } = await resizedReader();
    change(page, session);
    resize();
    assert.deepEqual(page.scroller.indexCalls, []);
  }
});

test('resize: an explicit nested target takes precedence over an earlier manual anchor', async () => {
  const { page, resize } = await resizedReader();
  page.pendingNumber = 7;
  page.locatePending();
  page.scroller.getItemRect = () => ({ y: 56, height: 300 });
  resize();
  assert.equal(page.currentNumber, 7);
  assert.equal(page.highlightedId, 7);
  assert.deepEqual(page.scroller.indexCalls, [[3, false, 'start']]);
});

test('leaving or changing accounts cancels an outstanding detail read without committing stale content', async () => {
  for (const cause of ['back', 'account']) {
    const { page, session, productionReload, api } = readerRuntime();
    Object.assign(page, { topicId: 100, entered: true, topicOwnerId: 7 });
    let finish, token;
    api.fetchTopic = (id, number, request, interactive) => {
      assert.equal(interactive, true);
      token = request;
      return new Promise(resolve => { finish = resolve; });
    };
    const pending = productionReload(7);
    if (cause === 'back') page.hideFromNavigation();
    else { session.user = { id: 8 }; session.revision++; page.accountChanged(); }
    assert.equal(token.isCancelled, true);
    finish({ id: 100, title: 'stale', postStream: { posts: [imagePost(7, 'old')], stream: [7] } });
    await pending;
    assert.equal(page.topic, undefined);
    assert.deepEqual(page.posts, []);
  }
});

function openMediaFloor(rect) {
  const state = readerRuntime();
  const { page } = state;
  const post = imagePost(7, '<img src="/uploads/7.png">');
  page.rows = [{ post }];
  page.posts = [post];
  page.currentNumber = 7;
  page.scroller.offset.yOffset = 2400;
  page.scroller.moves = [];
  page.scroller.getItemRect = index => index === 2 ? { ...rect } : { height: 0 };
  page.scroller.scrollBy = (x, y) => page.scroller.moves.push([x, y]);
  page.readerViewportChanged({ width: 0, height: 0 }, { width: 360, height: 700 });
  page.picture('/uploads/7.png', post);
  page.pictureVisibilityChanged();
  return { ...state, close() { page.backFromViewer(); page.pictureVisibilityChanged(); } };
}

test('media: a reader drag in the close-layout window wins over the previous position', () => {
  for (const source of [ScrollSource.DRAG, ScrollSource.FLING, ScrollSource.OTHER_USER_INPUT]) {
    const { page, close, layout } = openMediaFloor({ width: 360, height: 510, y: 56 });
    close();
    page.readScroll(160, ScrollState.Scroll, source);
    page.scroller.offset.yOffset += 160;
    layout();
    assert.equal(page.scroller.offset.yOffset, 2560);
    assert.deepEqual(page.scroller.moves, []);
    assert.deepEqual(page.scroller.indexCalls, []);
  }
});

test('media: reflow inside the viewer restores the tapped floor below the reader header', () => {
  const rect = { width: 360, height: 545, y: 56 };
  const { page, layout, close, reads } = openMediaFloor(rect);
  Object.assign(rect, { width: 720, height: 846, y: -140 });
  page.readerViewportChanged({ width: 360, height: 700 }, { width: 780, height: 360 });
  close();
  page.readScroll(0, ScrollState.Scroll, ScrollSource.DRAG);
  page.readScroll(2, ScrollState.Scroll, ScrollSource.SCROLLER);
  layout();
  assert.deepEqual(page.scroller.moves, [[0, -196]]);
  assert.deepEqual(page.scroller.restores, []);
  assert.deepEqual(page.scroller.indexCalls, []);
  assert.deepEqual(reads, []);
});

test('media: a multi-screen floor preserves its relative reading point over rotation', () => {
  const rect = { width: 360, height: 4943, y: -1094 };
  const { page, layout, close } = openMediaFloor(rect);
  const fraction = (336 - rect.y) / rect.height;
  Object.assign(rect, { width: 720, height: 8557 });
  page.readerViewportChanged({ width: 360, height: 700 }, { width: 780, height: 360 });
  close();
  layout();
  assert.equal(page.scroller.moves.length, 1);
  const restored = rect.y - page.scroller.moves[0][1];
  assert.ok(Math.abs((166 - restored) / rect.height - fraction) < 0.0001);
  assert.deepEqual(page.scroller.restores, []);
});

test('media: changed session, removed post, hidden route or a new selection invalidates the close callback', () => {
  for (const interrupt of [
    (page, session) => { session.user = { id: 9 }; },
    page => { page.rows = []; },
    page => { page.hidden = true; },
    page => { page.foreground = false; },
    page => { page.readerCovered = true; },
    page => { page.pendingNumber = 9; },
    page => { page.generation++; },
    page => { page.picture('/uploads/other.png'); page.closeFromViewer(); },
    page => { page.scroller.getItemRect = () => { throw Error('detached'); }; }
  ]) {
    const rect = { width: 360, height: 530, y: 56 };
    const { page, session, layout, close } = openMediaFloor(rect);
    close();
    rect.y = 90;
    interrupt(page, session);
    layout();
    assert.deepEqual(page.scroller.restores, [], interrupt.toString());
    assert.deepEqual(page.scroller.moves, [], interrupt.toString());
    assert.deepEqual(page.scroller.indexCalls, [], interrupt.toString());
  }
});

test('media: a retained row needs no scroll, and a displaced row uses its current index', () => {
  for (const displaced of [false, true]) {
    const rect = { width: 360, height: 530, y: 56 };
    const { page, layout, close } = openMediaFloor(rect);
    close();
    if (displaced) page.rows.unshift({ post: imagePost(1, 'earlier post') });
    layout();
    assert.deepEqual(page.scroller.restores, []);
    assert.deepEqual(page.scroller.moves, []);
    assert.deepEqual(page.scroller.indexCalls, displaced ? [[3, false, 'start']] : []);
  }
});

test('inbox: a failed first request retains the requested notification floor for explicit retry', async () => {
  const {page,productionReload,api,ForumApiError,layout}=readerRuntime();
  Object.assign(page,{topicId:42,entered:true,postNumber:7});
  api.fetchTopic=async()=>{throw new ForumApiError('network','offline');};
  await productionReload(7); layout();
  const action=topicSource.match(/\.onClick\(\(\) => \{ (this\.reload\(this\.pendingNumber \|\| (?:this\.failedInitialFloor \|\| )?this\.currentNumber\);) \}\)/);
  assert.ok(action);
  const retry=new Function(action[1]).bind(page);
  let retried; page.reload=n=>{retried=n;}; retry();
  assert.equal(retried,7);
});

test('inbox: only the visible requested post in the foreground topic confirms delivery', () => {
  for (const block of ['covered','account','background','entry','pending','missing','other-topic','loading','hidden','other-post','none']) {
    const {page,session}=readerRuntime();
    const seen=[];
    Object.assign(page,{entered:true,topic:{id:42},topicId:42,topicOwnerId:7,postNumber:7,currentNumber:7,
      onNoticeViewed:(...values)=>seen.push(values)});
    if (block==='covered') page.readerCovered=true;
    if (block==='account') session.user={id:8};
    if (block==='background') page.foreground=false;
    if (block==='entry') page.entered=false;
    if (block==='pending') page.pendingNumber=7;
    if (block==='other-topic') page.topic.id=99;
    if (block==='loading') page.loading=true;
    if (block==='hidden') page.hidden=true;
    if (block==='other-post') page.currentNumber=8;
    page.postVisibilityChanged(block==='missing'?8:7,true);
    assert.deepEqual(seen,block==='none'?[[42,7]]:[],block);
  }
});

async function splitDetail() {
  const state=readerRuntime();
  const {page,api,productionReload}=state;
  Object.assign(page,{topicId:100,postNumber:7,entered:true,topicOwnerId:7});
  const replies=[imagePost(7,'reply'),imagePost(8,'next')];
  api.fetchTopic=async()=>({id:100,title:'fixture',postStream:{posts:replies,stream:[1,6,7,8]}});
  const root=Promise.withResolvers();
  api.fetchPosts=(id,ids,token)=>{Object.assign(state,{id,ids,token});return root.promise;};
  state.request=productionReload(7);
  state.root=root;
  await new Promise(resolve=>setImmediate(resolve));
  return state;
}

test('connection: reply is reachable before its supplemental first post without a second jump',async()=>{
  const {page,request,root,layout}=await splitDetail();
  assert.equal(page.loading,false);
  assert.deepEqual(page.rows.map(r=>r.post.id),[7,8]);
  layout();
  assert.equal(page.currentNumber,7);
  assert.deepEqual(page.scroller.indexCalls,[[2,false,'start']]);
  root.resolve([imagePost(1,'first')]);await request;layout();
  assert.equal(page.readerPrimaryPost.id,1);
  assert.equal(page.currentNumber,7);
  assert.equal(page.scroller.indexCalls.length,1);
});

test('connection: leaving before the first post cancels the supplementary read and rejects its late result',async()=>{
  const {page,request,root,token,layout}=await splitDetail();
  page.hideFromNavigation();
  root.resolve([imagePost(1,'old')]);await request;layout();
  assert.equal(token?.isCancelled,true);
  assert.equal(page.readerPrimaryPost,undefined);
  assert.equal(page.error,'');
  assert.deepEqual(page.scroller.indexCalls,[]);
});

test('connection: delayed first post uses the current measured row, not the original requested floor',async()=>{
  const {page,request,root,layout}=await splitDetail();
  layout();page.scroller.indexCalls=[];
  page.scroller.getItemRect=index=>({x:0,y:index===3?-94:0,width:328,height:240});
  page.currentNumber=8;
  root.resolve([imagePost(1,'first')]);await request;layout();
  assert.equal(page.currentNumber,8);
  assert.deepEqual(page.scroller.indexCalls,[[4,false,'start',{extraOffset:150}]]);
});

test('connection: the previous-page action replaces an overlapping first-post request',async()=>{
  const {page,api,request,root,token,layout,ForumApiError}=await splitDetail();
  layout();
  let ids;
  api.fetchPosts=async(_,values)=>{ids=values;return [imagePost(1,'new'),imagePost(6,'prev')];};
  await page.loadSlice(true);
  root.reject(new ForumApiError('cancelled','aborted old fetch'));await request;layout();
  assert.equal(token?.isCancelled,true);
  assert.deepEqual(ids,[1,6]);
  assert.equal(page.readerPrimaryPost.cooked,'new');
  assert.equal(page.error,'');
});

test('connection: late first post cannot populate a new owner or a stale reader',async()=>{
  const {page,session,request,root}=await splitDetail();
  session.user={id:8};
  root.resolve([imagePost(1,'previous account')]);await request;
  assert.equal(page.readerPrimaryPost,undefined);
});

test('connection: a session confirmation retains an in-flight initial floor only within its original identity',async()=>{
  for (const change of ['same','account','generation']) {
    const {page,api,productionReload,session,reads}=readerRuntime();
    Object.assign(page,{topicId:100,entered:true,postNumber:7});
    let resolve;
    api.fetchTopic=()=>new Promise(r=>{resolve=r;});
    const pending=productionReload(7);
    if(change==='account')session.user={id:9};
    if(change==='generation')api.getSessionGeneration=()=>1;
    session.revision++;page.accountChanged();
    resolve({id:100,title:'old',postStream:{posts:[imagePost(7,'old')],stream:[7]}});
    await pending;
    assert.deepEqual(reads,[change==='same'?7:1],change);
    assert.deepEqual(page.posts,[]);
  }
});

test('connection: only login, verification or permission errors suggest authentication for failed initial details',async()=>{
  const label=topicSource.match(/if \((this\.error !== this\.detailPlainError)\) \{\s*Button\('登录/);
  const show=label?new Function('return '+label[1]):()=>true;
  for (const kind of ['network','not_found','timeout','rate_limited','rejected','authentication_required','verification_required','forbidden']) {
    const {page,api,productionReload,ForumApiError}=readerRuntime();
    Object.assign(page,{topicId:100,entered:true,postNumber:7});
    api.fetchTopic=async()=>{throw new ForumApiError(kind,kind);};
    await productionReload(7);
    assert.equal(show.call(page),['authentication_required','verification_required','forbidden'].includes(kind),kind);
  }
});

test('connection: late same-session startup confirmation cannot replay a failed empty reader',async()=>{
  for (const kind of ['network','rate_limited','rejected','verification_required','forbidden']) {
    const {page,api,productionReload,ForumApiError,reads,session}=readerRuntime();
    Object.assign(page,{topicId:100,entered:true,postNumber:7});
    api.fetchTopic=async()=>{throw new ForumApiError(kind,kind);};
    await productionReload(7);
    session.revision++;page.accountChanged();
    if (kind==='verification_required'||kind==='forbidden') {
      assert.equal(reads.length,1);
    } else {
      assert.deepEqual(reads,[]);
      assert.equal(page.failedInitialFloor,7);
      assert.equal(page.error,kind);
      session.user={id:19};session.revision++;page.accountChanged();
      assert.deepEqual(reads,[1]);
      assert.equal(page.error,'');
    }
  }
});

test('cross review: losing access before an account change cannot copy the previous reading position', async () => {
  const { page, session, pins, values, api, opened, settle, productionReload, ForumApiError } =
    await openPinnedReader([1, 4, 23]);
  values.set('pins_8', JSON.stringify([{ id: 100, floor: 4, title: '追更' }]));
  const read = api.fetchTopic;
  api.fetchTopic = async () => { throw new ForumApiError('forbidden', 'denied'); };
  await productionReload(23);
  assert.equal(page.topic, undefined);
  api.fetchTopic = read;
  session.user = { id: 8 }; session.revision++;
  page.accountChanged();
  await settle();
  page.hideFromNavigation();
  await pins.load(8);
  assert.deepEqual(opened, [23, 4]);
  assert.equal(pins.find(8, 100).floor, 4);
  assert.equal(JSON.parse(values.get('pins_7'))[0].floor, 23);
});

test('cross review: earlier posts may turn the current floor into a collapsed fourth child', async () => {
  const { page, api, productionReload, layout } = readerRuntime();
  Object.assign(page, { topicId: 100, postNumber: 7, entered: true });
  const reply = n => ({ ...imagePost(n, 'reply'), replyToPostNumber: 2 });
  api.fetchTopic = async () => ({ id: 100, title: 'thread', postStream: {
    posts: [imagePost(1, 'root'), reply(7)], stream: [1, 2, 3, 4, 5, 6, 7] } });
  api.fetchPosts = async () => [imagePost(2, 'parent'), ...[3, 4, 5, 6].map(reply)];
  await productionReload(7); layout();
  await page.loadSlice(true); layout();
  assert.equal(page.pendingNumber, 0);
  assert.equal(page.rows.at(-1).post.postNumber, 7);
  assert.equal(page.scroller.indexCalls.at(-1)[0], 8);
  assert.equal(page.currentPin()?.floor, 7);
});

test('cross review: an orphaned reply expansion cannot continue its old IDs on a new account', async () => {
  const { page, api, session } = readerRuntime();
  Object.assign(page, { topicId: 100, topicOwnerId: 7, entered: true, topic: { id: 100 } });
  const first = Promise.withResolvers();
  const ids = [];
  api.fetchReplies = async id => { ids.push(id); return ids.length === 1 ? first.promise : []; };
  const old = page.expandReplies({ rootId: 21, unloadedIds: [21, 22] });
  session.user = { id: 8 }; session.revision++;
  page.accountChanged();
  first.reject(new Error('old account cancelled'));
  await old;
  assert.deepEqual(ids, [21]);
  assert.equal(page.error, '');
  assert.deepEqual(page.completedReplies, []);
  assert.deepEqual(page.loadingReplies, []);
});

test('cross review: retry from a retained topic targets the failed jump, then releases it on local navigation', async () => {
  const { page, productionReload, api, ForumApiError, layout } = readerRuntime();
  Object.assign(page, { entered: true, topicId: 100 });
  api.fetchTopic = async () => ({ id: 100, title: 'topic', postStream: {
    posts: [imagePost(1, 'root'), imagePost(2, 'second'), imagePost(3, 'local')], stream: [1, 2, 3, 42] } });
  await productionReload(3); layout();
  api.fetchTopic = async () => { throw new ForumApiError('timeout', 'timeout'); };
  await productionReload(42); layout();
  assert.equal(page.currentNumber, 3);
  assert.equal(page.pendingNumber || page.failedInitialFloor || page.currentNumber, 42);
  page.jump(2); layout();
  assert.equal(page.pendingNumber || page.failedInitialFloor || page.currentNumber, 2);
});

test('cross review: a missing target and failed first-post read cannot reset a pin to another visible floor', async () => {
  const { page, productionReload, api, ForumApiError, layout } = readerRuntime();
  Object.assign(page, { entered: true, topicId: 100, postNumber: 23 });
  api.fetchTopic = async () => ({ id: 100, title: 'topic', postStream: {
    posts: [imagePost(21, 'nearby')], stream: [1, 21, 24] } });
  api.fetchPosts = async () => { throw new ForumApiError('timeout', 'timeout'); };
  await productionReload(23); layout();
  page.nativeIndexChanged(2, 2, 2);
  assert.equal(page.currentPin(), undefined);
  assert.equal(page.pendingNumber || page.failedInitialFloor || page.currentNumber, 23);
});
