import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const compiler = [
  process.env.DEVECO_TYPESCRIPT_PATH,
  '/Applications/DevEco-Studio.app/Contents/tools/hvigor/hvigor/node_modules/typescript/lib/typescript.js',
  '/Applications/DevEco-Studio.app/Contents/tools/arktsdoc/node_modules/typescript/lib/typescript.js',
  '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/node_modules/typescript/lib/typescript.js'
].find(candidate => candidate && existsSync(candidate));
assert.ok(compiler, 'DevEco SDK TypeScript is required; set DEVECO_TYPESCRIPT_PATH for another installation.');
const ts = require(compiler);
const source = name => readFileSync(fileURLToPath(new URL(`../app/entry/src/main/ets/${name}.ets`, import.meta.url)), 'utf8');

function extract(value, startMarker, endMarker) {
  const start = value.indexOf(startMarker);
  const end = value.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `Production extraction failed: ${startMarker} / ${endMarker}`);
  return value.slice(start, end);
}

function load(value, bindings = {}) {
  const result = ts.transpileModule(value, {
    fileName: 'composer-lifecycle-production-extract.ts',
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS }, reportDiagnostics: true
  });
  assert.equal((result.diagnostics || []).filter(item => item.category === ts.DiagnosticCategory.Error).length, 0);
  const module = { exports: {} };
  new Function('module', 'exports', ...Object.keys(bindings), result.outputText)
    (module, module.exports, ...Object.values(bindings));
  return module.exports;
}

const plainComposer = (extract(source('pages/ComposerPage'), 'interface DraftAttachment', '  @Builder\n') + '\n}\n')
  .replace(/^@ComponentV2\s*$/gm, '').replace('export struct ComposerPage', 'export class ComposerPage')
  .replace(/^\s*@Computed\s*\n/gm, '\n').replace(/^\s*@Monitor\([\s\S]*?\)\s*\n/gm, '\n')
  .replace(/@(Param|Event|Local) /g, '');
const cancellation = load(extract(source('services/ForumApi'), 'export enum ForumErrorKind', 'export interface BrowserRequest'));
const draftRepository = load(source('services/DraftRepository').replace(/^import .*;\n/gm, ''));
const settle = () => new Promise(resolve => setImmediate(resolve));

function runtime({ delayedGet = false, creatingTopic = false, savedDraft } = {}) {
  const replyKey = 'draft_7_100_0_0';
  const key = creatingTopic ? 'draft_topic_7' : replyKey;
  const saved = new Map([[replyKey, 'previously saved draft']]);
  if (creatingTopic) {
    saved.set(key, savedDraft ?? JSON.stringify({ version: 1, title: 'A new discussion', categoryId: 4, tags: '鸿蒙,开发', raw: 'new topic draft' }));
  }
  const puts = [];
  const gets = [];
  const dialogs = [];
  const done = [];
  const submitted = [];
  const created = [];
  const toasts = [];
  const writes = [];
  const categoryReads = [];
  const permissions = { categories: [{ id: 4, name: '开发调优', canCreateTopic: true }],
    result: { queued: false, topicId: 567, postNumber: 1, pendingCount: 0 } };
  const timers = new Map();
  let timerId = 0;
  let releaseGet;
  let enteredGet;
  const getEntered = new Promise(resolve => { enteredGet = resolve; });
  const session = { user: { id: 7 }, revision: 1 };
  const forbidden = () => { throw new Error('Native, device and real network I/O is prohibited in this fixture.'); };
  const store = {
    async get(draftKey, fallback) {
      gets.push(draftKey);
      enteredGet();
      if (delayedGet) { return new Promise(resolve => { releaseGet = resolve; }); }
      return saved.get(draftKey) ?? fallback;
    },
    async put(draftKey, value) { puts.push({ key: draftKey, value }); saved.set(draftKey, value); },
    async flush() {},
    async delete(draftKey) { saved.delete(draftKey); }
  };
  const api = {
      async fetchTopic(topicId) {
        assert.equal(creatingTopic, false, 'New-topic preparation and submission must never request topic 0.');
        return { id: topicId, title: 'fixture topic', canReply: true };
      },
      async fetchCreateTopicCategories(request) { categoryReads.push(request); return permissions.categories; },
      async createTopic(title, raw, categoryId, tags, request) {
        writes.push({ title, raw, categoryId, tags, request });
        return permissions.result;
      },
      async createPost(topicId, raw, replyTo, request) {
        writes.push({ topicId, raw, replyTo, request });
        return { id: 501, topicId: 100, postNumber: 9, replyToPostNumber: 0 };
      },
      fetchPosts: forbidden, fetchPostRaw: forbidden, updatePost: forbidden, uploadFile: forbidden
  };
  const repo = load(source('services/DraftRepository').replace(/^import .*;\n/gm, ''));
  const selections = repo.localDraftAttachments;
  const io = { open: forbidden };
  const photos = { PhotoSelectOptions: class {}, PhotoViewMIMETypes: { IMAGE_TYPE: 1 }, PhotoViewPicker: forbidden };
  const { ComposerPage } = load(plainComposer, {
    forumSession: session, loadAppearanceSettings: () => ({}), ...cancellation, ...repo,
    uploadedFileMarkdown: load(source('models/ForumModels')).uploadedFileMarkdown,
    forumApi: api, $r: name => name,
    preferences: { async getPreferences() { return store; } },
    fileIo: io, picker: { DocumentViewPicker: forbidden },
    photoAccessHelper: photos,
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  const page = new ComposerPage();
  page.presentedAsSheet = true;
  page.creatingTopic = creatingTopic;
  page.topicId = creatingTopic ? 0 : 100;
  page.getUIContext = () => ({
    getHostContext: () => ({}), showAlertDialog: options => dialogs.push(options),
    getPromptAction: () => ({ showToast(options) { toasts.push(options.message); } })
  });
  page.onSubmitted = number => submitted.push(number);
  page.onTopicCreated = (topicId, postNumber) => created.push({ topicId, postNumber });
  page.onDone = () => {
    done.push({ submitting: page.submitting, receipt: page.submissionSucceeded });
    // Mimic the native sheet disappearing immediately after the parent accepts onDone.
    page.presentationHidden();
  };
  return { page, session, key, replyKey, saved, puts, gets, dialogs, done, submitted, created, toasts,
    photos, io, selections, store,
    writes, timers, getEntered, permissions, categoryReads, api,
    releaseGet: value => releaseGet(value) };
}

test('loaded drafts survive permission rechecks and keep-close saves their current text', async () => {
  const state = runtime();
  state.page.presentationShown();
  await settle();
  assert.equal(state.page.draftLoaded, true);
  assert.equal(state.page.draft, 'previously saved draft');
  let stops = 0;
  state.page.textAreaController = { stopEditing() { stops++; } };
  state.page.toggleEmoji();
  assert.equal(state.page.showEmoji, true);
  assert.equal(stops, 1, 'Opening the inline palette releases editing before showing emoji.');
  state.page.toggleEmoji();
  assert.equal(state.page.showEmoji, false);
  assert.equal(stops, 1, 'Closing the palette does not repeat keyboard dismissal.');
  state.page.changeDraft('current edited draft');
  state.page.initialized = false;
  await state.page.prepare();
  assert.equal(state.page.draftLoaded, true);
  assert.equal(state.page.draft, 'current edited draft', 'A permission recheck must not reload an older stored value.');
  assert.deepEqual(state.gets, [state.key]);
  state.page.requestClose();
  assert.equal(state.done.length, 0);
  assert.equal(state.dialogs.length, 1);
  state.dialogs[0].primaryButton.action();
  await settle();
  assert.equal(state.done.length, 1);
  assert.equal(state.saved.get(state.key), 'current edited draft');
  assert.ok(state.puts.filter(item => item.key === state.key).every(item => item.value === 'current edited draft'));
  assert.equal(state.page.draftLoaded, false);
  assert.equal(state.timers.size, 0);
});

test('discard-close removes a loaded draft without recreating it during sheet cleanup', async () => {
  const state = runtime();
  state.page.presentationShown();
  await settle();
  state.page.requestClose();
  assert.equal(state.dialogs.length, 1);
  assert.equal(state.dialogs[0].title, '保存草稿？');
  assert.equal(state.dialogs[0].secondaryButton.fontColor, 'app.color.error');
  state.dialogs[0].secondaryButton.action();
  await settle();
  assert.equal(state.done.length, 1);
  assert.equal(state.saved.has(state.key), false);
  assert.deepEqual(state.puts, [], 'Disappear cleanup must not write back a discarded draft.');
  assert.equal(state.page.discardedDraft, true);
  assert.equal(state.page.draftLoaded, false);
});

test('reply preview activates after the draft loads and remains closable while generating the preview', async () => {
  const { page } = runtime();
  assert.equal(page.canPreview, false);
  page.presentationShown();
  assert.equal(page.canPreview, false);
  await settle();
  assert.equal(page.canPreview, true);
  page.previewing = true;
  page.previewBusy = true;
  assert.equal(page.canPreview, true);
});

test('successful submission can close while busy without cancelling its receipt or saving an empty draft', async () => {
  const state = runtime();
  state.page.presentationShown();
  await settle();
  await state.page.submit();
  assert.deepEqual(state.done, [{ submitting: true, receipt: true }]);
  assert.deepEqual(state.submitted, [9]);
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].request.isCancelled, false);
  assert.equal(state.page.submitting, false);
  assert.equal(state.page.canSubmit, false);
  assert.equal(state.saved.has(state.key), false);
  assert.deepEqual(state.puts, []);
  await state.page.submit();
  assert.equal(state.writes.length, 1, 'The closed successful composer cannot resubmit the same receipt.');
});

test('closing or changing account during store.get never overwrites an unrestored saved draft', async () => {
  for (const interrupt of ['close', 'account']) {
    const state = runtime({ delayedGet: true });
    state.page.presentationActive = true;
    const preparing = state.page.prepare();
    await state.getEntered;
    assert.ok(state.page.store, 'The preferences object is acquired while its restore read remains pending.');
    assert.equal(state.page.loading, true);
    assert.equal(state.page.draftLoaded, false);
    assert.equal(state.page.draft, '');
    if (interrupt === 'close') {
      state.page.requestClose();
      assert.equal(state.dialogs.length, 0, 'An unloaded draft cannot be mistaken for a user edit or offered for discard.');
      assert.equal(state.done.length, 1);
    } else {
      state.session.user = { id: 8 };
      state.session.revision++;
      state.page.accountChanged();
    }
    assert.deepEqual(state.puts, []);
    assert.equal(state.saved.get(state.key), 'previously saved draft');
    state.releaseGet('previously saved draft');
    await preparing;
    assert.equal(state.page.draftLoaded, false, 'A cancelled or former-owner read cannot mark the new state ready.');
    assert.deepEqual(state.puts, []);
    assert.equal(state.saved.get(state.key), 'previously saved draft');
  }
});

test('new-topic drafts restore and save all metadata under an account key without changing reply drafts', async () => {
  const state = runtime({ creatingTopic: true });
  state.page.presentationShown();
  await settle();
  assert.equal(state.page.title, '发表话题');
  assert.equal(state.page.newTopicTitle, 'A new discussion');
  assert.equal(state.page.categoryId, 4);
  assert.equal(state.page.tagsText, '鸿蒙,开发');
  assert.equal(state.page.draft, 'new topic draft');
  assert.equal(state.page.canSubmit, true);
  state.page.changeTopicTitle('Edited discussion title');
  state.page.changeTags('鸿蒙，开发, 鸿蒙');
  state.page.changeDraft('Edited discussion body');
  state.page.initialized = false;
  await state.page.prepare();
  assert.deepEqual(state.gets, [state.key], 'A permission refresh must not restore an older draft over current edits.');
  state.page.requestClose();
  assert.equal(state.dialogs.length, 1);
  state.dialogs[0].primaryButton.action();
  await settle();
  assert.deepEqual(JSON.parse(state.saved.get(state.key)), {
    version: 1, title: 'Edited discussion title', categoryId: 4, tags: '鸿蒙，开发, 鸿蒙', raw: 'Edited discussion body'
  });
  assert.equal(state.saved.get(state.replyKey), 'previously saved draft');
  assert.equal(state.done.length, 1);
  assert.equal(state.writes.length, 0);
});

test('title, category and tags alone all trigger draft confirmation and discard removes their saved metadata', async () => {
  for (const field of ['title', 'category', 'tags']) {
    const state = runtime({ creatingTopic: true, savedDraft: '' });
    state.page.presentationShown();
    await settle();
    if (field === 'title') { state.page.changeTopicTitle('Only a title so far'); }
    if (field === 'category') { state.page.changeCategory(0); }
    if (field === 'tags') { state.page.changeTags('鸿蒙'); }
    await state.page.saveDraft();
    assert.equal(state.page.draft, '');
    assert.equal(state.page.canSubmit, false);
    state.page.requestClose();
    assert.equal(state.dialogs.length, 1, `${field} edits need keep/discard confirmation even without body text.`);
    state.dialogs[0].secondaryButton.action();
    await settle();
    assert.equal(state.saved.has(state.key), false);
    assert.equal(state.page.newTopicTitle, '');
    assert.equal(state.page.categoryId, 0);
    assert.equal(state.page.tagsText, '');
    assert.equal(state.done.length, 1);
    assert.equal(state.saved.get(state.replyKey), 'previously saved draft');
  }
});

test('restored categories are revalidated and new-topic submission requires title, category and content', async () => {
  const state = runtime({ creatingTopic: true });
  state.permissions.categories = [{ id: 9, name: '可用分类' }];
  state.page.presentationShown();
  await settle();
  assert.equal(state.page.categoryId, 0, 'A category removed from live permissions cannot stay selected.');
  assert.equal(state.page.newTopicTitle, 'A new discussion');
  assert.equal(state.page.draft, 'new topic draft');
  assert.match(state.page.error, /重新选择分类/);
  await state.page.submit();
  assert.equal(state.writes.length, 0);
  state.page.changeCategory(0);
  state.page.changeTopicTitle('   ');
  await state.page.submit();
  assert.equal(state.writes.length, 0);
  state.page.changeTopicTitle('Title restored');
  state.page.changeDraft('');
  await state.page.submit();
  assert.equal(state.writes.length, 0);
  state.page.changeDraft('Body restored');
  assert.equal(state.page.canSubmit, true);
});

test('a created new topic uses the dedicated callback only after receipt, then clears its draft', async () => {
  const state = runtime({ creatingTopic: true });
  state.page.presentationShown();
  await settle();
  state.page.changeTopicTitle('  Ready to publish  ');
  state.page.changeTags('鸿蒙,开发，鸿蒙');
  assert.equal(state.writes.length, 0, 'Typing or restoring a draft cannot publish it.');
  await state.page.submit();
  assert.equal(state.categoryReads.length, 2, 'Fetch permissions once when opening and once before explicit publication.');
  assert.equal(state.writes.length, 1);
  assert.deepEqual({ ...state.writes[0], request: undefined }, {
    title: 'Ready to publish', raw: 'new topic draft', categoryId: 4, tags: ['鸿蒙', '开发'], request: undefined
  });
  assert.deepEqual(state.created, [{ topicId: 567, postNumber: 1 }]);
  assert.deepEqual(state.submitted, []);
  assert.deepEqual(state.toasts, ['话题已发表']);
  assert.deepEqual(state.done, [{ submitting: true, receipt: true }]);
  assert.equal(state.writes[0].request.isCancelled, false);
  assert.equal(state.saved.has(state.key), false);
  assert.equal(state.saved.get(state.replyKey), 'previously saved draft');
  await state.page.submit();
  assert.equal(state.writes.length, 1, 'A successful closed composer cannot resubmit.');
});

test('queued new topics clear the draft and explain moderation without navigating or sending a reply receipt', async () => {
  const state = runtime({ creatingTopic: true });
  state.permissions.result = { queued: true, topicId: 0, postNumber: 0, pendingCount: 1 };
  state.page.presentationShown();
  await settle();
  await state.page.submit();
  assert.equal(state.writes.length, 1);
  assert.deepEqual(state.created, []);
  assert.deepEqual(state.submitted, []);
  assert.deepEqual(state.toasts, ['话题已提交，等待审核后显示']);
  assert.equal(state.done.length, 1);
  assert.equal(state.saved.has(state.key), false);
});

test('permission loss before publication prevents both attachment uploads and topic creation while retaining the draft', async () => {
  const state = runtime({ creatingTopic: true });
  state.page.presentationShown();
  await settle();
  state.page.attachments = [{ id: 'selected', name: 'local.png' }];
  state.permissions.categories = [];
  await state.page.submit();
  assert.equal(state.writes.length, 0);
  assert.equal(state.page.attachments.length, 1);
  assert.equal(state.page.permitted, false);
  assert.equal(state.page.categoryId, 0);
  assert.match(state.page.error, /不可发帖/);
  assert.equal(JSON.parse(state.saved.get(state.key)).raw, 'new topic draft');
  assert.deepEqual(state.done, []);
});

test('validation or unknown publication results retain all draft metadata and do not retry automatically', async () => {
  for (const message of ['标题不符合分类要求', '无法确认发表结果，请先核对个人话题，避免重复发布。']) {
    const state = runtime({ creatingTopic: true });
    state.api.createTopic = async (...args) => { state.writes.push(args); throw new Error(message); };
    state.page.presentationShown();
    await settle();
    await state.page.submit();
    await settle();
    assert.equal(state.writes.length, 1);
    assert.equal(state.page.submissionSucceeded, false);
    assert.equal(state.page.error, message);
    assert.deepEqual(state.created, []);
    assert.deepEqual(state.done, []);
    assert.deepEqual(JSON.parse(state.saved.get(state.key)), {
      version: 1, title: 'A new discussion', categoryId: 4, tags: '鸿蒙,开发', raw: 'new topic draft'
    });
  }
});

test('an account switch while new-topic permissions are pending stops publication and saves only the original owner draft', async () => {
  const state = runtime({ creatingTopic: true });
  state.page.presentationShown();
  await settle();
  let release;
  state.api.fetchCreateTopicCategories = () => new Promise(resolve => { release = resolve; });
  const submitting = state.page.submit();
  await settle();
  state.session.user = { id: 8 };
  state.session.revision++;
  state.page.accountChanged();
  release([{ id: 4, name: '开发调优' }]);
  await submitting;
  await settle();
  assert.equal(state.writes.length, 0);
  assert.equal(state.page.newTopicTitle, '');
  assert.equal(state.page.categoryId, 0);
  assert.equal(state.page.tagsText, '');
  assert.equal(state.page.draftLoaded, false);
  assert.equal(state.saved.has('draft_topic_8'), false);
  assert.equal(JSON.parse(state.saved.get(state.key)).title, 'A new discussion');
  assert.deepEqual(state.done, []);
});

test('confirmed publication remains successful when its draft flush outlives the account or sheet, without stale UI callbacks', async () => {
  for (const interrupt of ['account', 'hidden']) {
    const state = runtime({ creatingTopic: true });
    state.page.presentationShown();
    await settle();
    let releaseFlush;
    state.page.store.flush = () => new Promise(resolve => { releaseFlush = resolve; });
    const submitting = state.page.submit();
    await settle();
    assert.equal(state.writes.length, 1);
    assert.equal(state.page.submissionSucceeded, true, 'The server receipt precedes local cleanup.');
    assert.equal(state.saved.has(state.key), false);
    if (interrupt === 'account') {
      state.session.user = { id: 8 };
      state.session.revision++;
      state.page.accountChanged();
      // Another account can restore its editor after this request loses ownership.
      state.page.draft = 'new owner body';
      state.page.newTopicTitle = 'new owner title';
      state.page.categoryId = 12;
      state.page.tagsText = 'new-owner-tag';
    } else {
      state.page.presentationHidden();
    }
    releaseFlush();
    await submitting;
    assert.equal(state.page.submissionSucceeded, true, 'An invalid UI owner must not turn a confirmed server success into failure.');
    assert.equal(state.page.submitting, false);
    assert.equal(state.saved.has(state.key), false, 'Account changes cannot re-save the published draft.');
    assert.deepEqual(state.puts, []);
    assert.deepEqual(state.toasts, []);
    assert.deepEqual(state.created, []);
    assert.deepEqual(state.submitted, []);
    assert.deepEqual(state.done, []);
    if (interrupt === 'account') {
      assert.equal(state.page.draft, 'new owner body');
      assert.equal(state.page.newTopicTitle, 'new owner title');
      assert.equal(state.page.categoryId, 12);
      assert.equal(state.page.tagsText, 'new-owner-tag');
    }
  }
});

test('known category tag requirements count distinct tags and block publication before attachment I/O', async () => {
  const state = runtime({ creatingTopic: true });
  state.permissions.categories = [{ id: 4, name: '开发调优', minimumRequiredTags: 2 }];
  state.page.presentationShown();
  await settle();
  state.page.attachments = [{ id: 'selected', name: 'local.png' }];
  state.page.changeTags('鸿蒙，鸿蒙');
  assert.equal(state.page.canSubmit, false);
  await state.page.submit();
  assert.equal(state.writes.length, 0);
  assert.equal(state.categoryReads.length, 1, 'Known unmet constraints do not start publication or attachment I/O.');
  state.page.changeTags('鸿蒙，开发');
  assert.equal(state.page.canSubmit, true);
  state.permissions.categories = [{ id: 4, name: '开发调优', minimumRequiredTags: 3 }];
  await state.page.submit();
  assert.equal(state.categoryReads.length, 2);
  assert.equal(state.writes.length, 0, 'Refreshed tag requirements also run before reading or uploading attachments.');
  assert.equal(state.page.attachments.length, 1);
  assert.match(state.page.error, /至少需要 3 个不同标签/);
  assert.equal(state.page.canSubmit, false);
  assert.equal(JSON.parse(state.saved.get(state.key)).tags, '鸿蒙，开发');
});

test('empty new-topic metadata is not restored as a draft and late changes cannot resurrect discarded or published drafts', async () => {
  const state = runtime({ creatingTopic: true });
  state.page.presentationShown();
  await settle();
  state.page.draft = '';
  state.page.newTopicTitle = '';
  state.page.categoryId = 0;
  state.page.tagsText = '';
  await state.page.saveDraft();
  assert.equal(state.saved.has(state.key), false);
  assert.equal(state.page.saveMessage, '');
  state.page.discardedDraft = true;
  state.page.draft = 'late text-change callback';
  await state.page.saveDraft();
  assert.equal(state.saved.has(state.key), false);
  state.page.discardedDraft = false;
  state.page.submissionSucceeded = true;
  await state.page.saveDraft();
  assert.equal(state.saved.has(state.key), false);
});

test('a requested quote appends after the existing account draft exactly once and survives permission retries', async () => {
  const state = runtime();
  state.page.initialQuote = '[quote="fixture, post:3, topic:100"]\nOriginal words\n[/quote]';
  state.page.presentationShown(); await settle();
  assert.equal(state.page.draft, 'previously saved draft\n\n' + state.page.initialQuote + '\n\n');
  state.page.initialized = false; await state.page.prepare();
  assert.equal(state.page.draft.match(/Original words/g).length, 1);
  await state.page.saveDraft();
  assert.equal(state.saved.get(state.key), state.page.draft);
  const metadata = JSON.parse(state.saved.get(draftRepository.draftMetadataKey(state.key)));
  assert.equal(metadata.topicTitle, 'fixture topic'); assert.ok(metadata.updatedAt > 0);
});

test('an account change during draft restoration cannot apply the original account quote or overwrite its draft', async () => {
  const state = runtime({ delayedGet: true }); state.page.initialQuote = '[quote]Private quoted words[/quote]';
  state.page.presentationShown(); await state.getEntered;
  state.session.user = { id: 8 }; state.session.revision++; state.page.accountChanged();
  state.releaseGet('previously saved draft'); await settle();
  assert.equal(state.page.draft, ''); assert.equal(state.page.draftLoaded, false);
  assert.equal(state.saved.get(state.key), 'previously saved draft'); assert.deepEqual(state.puts, []);
});

test('supplementary draft-list metadata failure cannot prevent the actual draft from being flushed', async () => {
  const state = runtime(); state.page.presentationShown(); await settle();
  const store = state.page.store; const originalPut = store.put;
  let flushes = 0;
  store.put = async (key, value) => {
    if (key.startsWith('draft_metadata_v1_')) { throw new Error('fixture metadata unavailable'); }
    await originalPut(key, value);
  };
  store.flush = async () => { flushes++; };
  state.page.changeDraft('Keep the actual text'); await state.page.saveDraft();
  assert.equal(state.saved.get(state.key), 'Keep the actual text'); assert.equal(flushes, 1);
  assert.equal(state.page.saveMessage, '草稿已保存在本机');
});

async function openReply() {
  const state = runtime();
  state.page.presentationShown();
  await settle();
  return state;
}

function blockedWrite(store, key) {
  const put = store.put.bind(store);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let first = true;
  store.put = async (target, value) => {
    if (target === key && first) { first = false; await gate; }
    await put(target, value);
  };
  return release;
}

test('recovery: save-and-close keeps unsaved text on a failed flush and permits a retry', async () => {
  const { page, store, dialogs, done, saved, key } = await openReply();
  page.changeDraft('unsaved final edit');
  store.flush = async () => { throw new Error('disk unavailable'); };
  page.requestClose();
  dialogs.at(-1).primaryButton.action();
  await settle();
  assert.equal(done.length, 0);
  assert.equal(page.draft, 'unsaved final edit');
  assert.match(page.error, /保存/);
  store.flush = async () => {};
  page.requestClose();
  dialogs.at(-1).primaryButton.action();
  await settle();
  assert.equal(done.length, 1);
  assert.equal(saved.get(key), 'unsaved final edit');
});

test('recovery: late autosave cannot recreate a discarded or submitted draft', async () => {
  for (const action of ['discard', 'submit']) {
    const { page, saved, store, key, done, dialogs } = await openReply();
    const release = blockedWrite(store, key);
    page.changeDraft('older');
    const pending = page.saveDraft();
    await settle();
    if (action === 'discard') { page.requestClose(); dialogs.at(-1).secondaryButton.action(); }
    const close = action === 'submit' ? page.submit() : Promise.resolve();
    await settle();
    release();
    await Promise.all([pending, close]); await settle();
    assert.equal(done.length, 1);
    assert.equal(saved.has(key), false, action);
    assert.equal(saved.has(draftRepository.draftMetadataKey(key)), false, action);
  }
});

test('recovery: a rapid reopen reads the last saved revision, not an earlier in-flight autosave', async () => {
  const { page, saved, store, key } = await openReply();
  const release = blockedWrite(store, key);
  page.changeDraft('older');
  const pending = page.saveDraft();
  await settle();
  page.changeDraft('last before hide');
  page.presentationHidden();
  page.presentationShown();
  await settle();
  release();
  await pending;
  await settle();
  assert.equal(saved.get(key), 'last before hide');
  assert.equal(page.draft, 'last before hide');
});

test('recovery: an old leave dialog cannot discard or close a reopened second account', async () => {
  const { page, session, dialogs, saved, done } = await openReply();
  page.requestClose();
  const stale = dialogs.at(-1);
  session.user = { id: 8 }; session.revision++;
  page.accountChanged();
  const next = 'draft_8_100_0_0';
  saved.set(next, 'second owner');
  page.initialized = false;
  await page.prepare();
  stale.secondaryButton.action();
  stale.primaryButton.action();
  await settle();
  assert.equal(done.length, 0);
  assert.equal(saved.get(next), 'second owner');
  assert.equal(page.draft, 'second owner');
});

test('recovery: forced sheet teardown during photo upload retains text and rejects the late upload', async () => {
  const { page, key, saved, api, writes, done, selections } = await openReply();
  const item = { id: 'a', uri: 'mock://photo', size: 2, name: 'a.png', mime: 'image/png' };
  page.attachments = [item]; selections.set(key, page.attachments);
  page.changeDraft('last before upload');
  let finish;
  page.attachmentBytes = async () => new ArrayBuffer(2);
  api.uploadFile = () => new Promise(resolve => { finish = resolve; });
  const result = page.submit();
  await settle();
  page.presentationHidden();
  finish({ fileName: 'a.png', height: 2, width: 2, shortUrl: 'upload://mock' });
  await result;
  await settle();
  assert.equal(saved.get(key), 'last before upload');
  assert.equal(selections.get(key).length, 1);
  assert.deepEqual(writes, []);
  assert.deepEqual(done, []);
});

test('recovery: late picker failure cannot overwrite the account change warning', async () => {
  const { page, session, photos } = await openReply();
  let fail;
  photos.PhotoViewPicker = class { select() { return new Promise((_, reject) => { fail = reject; }); } };
  const pending = page.chooseAttachment(true);
  session.user = { id: 8 }; session.revision++;
  page.accountChanged();
  fail(new Error('previous owner file name'));
  await pending;
  assert.match(page.error, /账号已变化/);
  assert.equal(page.topicTitle, '');
  assert.equal(page.attachments.length, 0);
});

test('recovery: double submit and explicit retry after offline failure upload the photo once', async () => {
  const { page, api, saved, key, done } = await openReply();
  let uploads = 0, posts = 0;
  page.attachments = [{ id: 'a', uri: 'mock://photo', name: 'a.png', mime: 'image/png', size: 2 }];
  page.attachmentBytes = async () => new ArrayBuffer(2);
  api.uploadFile = async () => { uploads++; return { fileName: 'a.png', width: 2, height: 2, shortUrl: 'upload://mock' }; };
  api.createPost = async () => { if (++posts === 1) throw new Error('offline'); return { id: 501, topicId: 100, postNumber: 9, replyToPostNumber: 0 }; };
  await Promise.all([page.submit(), page.submit()]);
  assert.equal(uploads, 1); assert.equal(posts, 1);
  assert.match(saved.get(key), /upload:\/\/mock/);
  assert.equal(page.attachments.length, 0);
  assert.match(page.error, /offline/);
  assert.equal(done.length, 0);
  await page.submit();
  assert.equal(uploads, 1); assert.equal(posts, 2);
  assert.equal(done.length, 1);
  assert.equal(saved.has(key), false);
});

test('recovery: picker locks dismissal, cancellation is inert and a stale choice cannot enter another sheet', async () => {
  const { page, photos, io, done, dialogs, writes } = await openReply();
  let resolve;
  let opened = 0;
  io.OpenMode = { READ_ONLY: 1 };
  io.open = async () => { opened++; return { fd: 4 }; };
  photos.PhotoViewPicker = class { select() { return new Promise(finish => { resolve = finish; }); } };
  const cancel = page.chooseAttachment(true);
  page.requestClose();
  await page.submit();
  assert.equal(page.picking, true);
  assert.deepEqual(done, []); assert.deepEqual(dialogs, []); assert.deepEqual(writes, []);
  resolve({ photoUris: [] });
  await cancel;
  assert.equal(page.picking, false); assert.deepEqual(page.attachments, []);
  const late = page.chooseAttachment(true);
  const old = resolve;
  page.presentationHidden();
  page.presentationShown();
  await settle();
  const current = page.chooseAttachment(true);
  old({ photoUris: ['mock://private/first.png'] });
  await late;
  assert.equal(opened, 0); assert.equal(page.picking, true);
  resolve({ photoUris: [] });
  await current;
  assert.equal(page.picking, false);
});

test('recovery: photo selection is local through save and reopen and removal does not upload', async () => {
  const { page, photos, io, saved, key, dialogs, writes } = await openReply();
  const uri = 'mock://private/reader.png';
  let closed = 0;
  photos.PhotoViewPicker = class { async select() { return { photoUris: [uri] }; } };
  Object.assign(io, { OpenMode: { READ_ONLY: 1 }, open: async () => ({ fd: 7 }), stat: async () => ({ size: 15 }),
    close: async () => { closed++; } });
  page.changeDraft('');
  await page.chooseAttachment(true);
  assert.equal(page.attachments.length, 1); assert.equal(closed, 1);
  page.requestClose(); dialogs.at(-1).primaryButton.action();
  await settle();
  assert.ok(saved.has(key));
  assert.equal(JSON.stringify([...saved]).includes(uri), false);
  page.presentationShown(); await settle();
  assert.equal(page.attachments[0].uri, uri);
  page.removeAttachment(page.attachments[0].id);
  page.presentationHidden(); page.presentationShown(); await settle();
  assert.deepEqual(page.attachments, []);
  assert.deepEqual(writes, []);
});

test('recovery: offline preparation preserves stored text until permission is rechecked', async () => {
  const { page, api, saved, key, writes } = runtime();
  const online = api.fetchTopic;
  api.fetchTopic = async () => { throw new Error('offline'); };
  page.presentationShown(); await settle();
  assert.equal(page.permitted, false);
  assert.equal(page.draftLoaded, false);
  assert.equal(saved.get(key), 'previously saved draft');
  await page.submit();
  api.fetchTopic = online;
  page.initialized = false;
  await page.prepare();
  assert.equal(page.draft, 'previously saved draft');
  assert.equal(page.permitted, true);
  assert.deepEqual(writes, []);
});

test('recovery: discard failure keeps the editor, and stale completion cannot clear a different owner', async () => {
  const { page, store, session, saved, dialogs, done } = await openReply();
  const remove = store.delete.bind(store);
  store.delete = async () => { throw new Error('read only'); };
  page.requestClose(); dialogs.at(-1).secondaryButton.action(); await settle();
  assert.equal(done.length, 0); assert.match(page.error, /删除/);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  store.delete = async key => { await gate; await remove(key); };
  page.requestClose(); dialogs.at(-1).secondaryButton.action(); await settle();
  session.user = { id: 8 }; session.revision++; page.accountChanged();
  const key = 'draft_8_100_0_0';
  saved.set(key, 'owner 8');
  page.initialized = false; await page.prepare();
  release(); await settle();
  assert.equal(page.draft, 'owner 8');
  assert.equal(saved.get(key), 'owner 8'); assert.deepEqual(done, []);
});

async function openFloor({ edit=false, quote='', saved='' }={}) {
  const state=runtime();
  const {page,api}=state;
  page.replyTo=7;
  page.postId=edit?401:0;
  page.initialQuote=quote;
  state.key='draft_7_100_7_'+page.postId;
  if (saved) state.saved.set(state.key,saved);
  api.fetchTopic=async topicId=>({id:topicId,title:'主题 '+topicId,canReply:true});
  api.fetchPosts=async()=>[{id:401,topicId:100,postNumber:7,canEdit:true}];
  api.fetchPostRaw=async()=>'已公开的原文';
  page.presentationShown(); await settle();
  return state;
}

const floorQuote='[quote="reader, post:7, topic:100"]\n原楼层\n[/quote]';

test('integrity: different topic on the same floor never submits the previous edit text', async () => {
  const {page,saved}=await openFloor({edit:true});
  page.changeDraft('第一篇的修改');
  page.presentationHidden(); await settle();
  page.topicId=101; page.postId=0;
  page.presentationShown(); await settle();
  assert.equal(page.draft,'');
  assert.equal(page.initialRaw,'');
  assert.equal(page.canSubmit,false);
  assert.equal(saved.get('draft_7_100_7_401'),'第一篇的修改');
});

test('integrity: closing an unchanged edit creates no private copy of the published post', async () => {
  const {page,saved,key}=await openFloor({edit:true});
  page.requestClose(); await settle();
  assert.equal(saved.has(key),false);
  assert.equal(saved.has(draftRepository.draftMetadataKey(key)),false);
});

test('integrity: reopening the same quote leaves a saved quote and its whitespace unchanged', async () => {
  const saved='手写段落  \n\n'+floorQuote+'\n\n';
  const {page}=await openFloor({quote:floorQuote,saved});
  assert.equal(page.draft,saved);
});

test('integrity: adding a quote preserves existing trailing Markdown and appends exactly once', async () => {
  const saved='原有的 Markdown  \n\n\n';
  const {page}=await openFloor({quote:floorQuote,saved});
  assert.equal(page.draft,saved+floorQuote+'\n\n');
});

test('integrity: pasted text is queued for storage on background before the debounce timer fires', async () => {
  const {page,saved,session,key,timers,writes}=await openFloor();
  const pasted='仅在内存构造的文本\n\n🙂\n代码  ';
  page.changeDraft(pasted);
  session.foreground=false; page.previewForegroundChanged();
  await settle();
  assert.equal(saved.get(key),pasted);
  assert.equal(timers.size,0);
  assert.equal(writes.length,0);
});

test('integrity: a completed older flush never reports a newer draft as saved', async () => {
  const {page,store,key}=await openFloor();
  const release=blockedWrite(store,key);
  page.changeDraft('第一稿'); const saving=page.saveDraft();
  page.changeDraft('第二稿'); release(); await saving;
  assert.notEqual(page.saveMessage,'草稿已保存在本机');
  await page.saveDraft();
  assert.equal(page.saveMessage,'草稿已保存在本机');
});

test('integrity: ambiguous or mismatched reply receipts cannot clear or redirect a draft', async () => {
  for (const patch of [{topicId:101},{postNumber:0},{postNumber:2.5},{replyToPostNumber:8},{id:0}]) {
    const {page,api,saved,key,writes,submitted,done}=await openFloor();
    api.createPost=async(...values)=>{writes.push(values); return {id:888,topicId:100,postNumber:19,replyToPostNumber:7,...patch};};
    page.changeDraft('有待确认的回复');
    await page.submit(); await settle();
    assert.equal(writes.length,1);
    assert.equal(page.submissionSucceeded,false,JSON.stringify(patch));
    assert.deepEqual(submitted,[]);
    assert.deepEqual(done,[]);
    assert.equal(saved.get(key),'有待确认的回复');
    assert.match(page.error,/未确认|无法确认/);
    page.presentationHidden(); await settle();
    page.presentationShown(); await settle();
    assert.equal(page.draft,'有待确认的回复');
    assert.equal(writes.length,1);
  }
});

test('integrity: a receipt for a different edit cannot delete the draft of the original floor', async () => {
  for(const patch of [{id:402},{topicId:101},{postNumber:8}]) {
    const {page,api,saved,key,submitted}=await openFloor({edit:true});
    api.updatePost=async()=>({id:401,topicId:100,postNumber:7,...patch});
    page.changeDraft('还没有确认的修改'); await page.submit();
    assert.equal(saved.get(key),'还没有确认的修改');
    assert.deepEqual(submitted,[]);
  }
});

test('integrity: transient UI feedback failure cannot turn a confirmed reply into a retry', async () => {
  const {page,api,done,submitted,saved,key}=await openFloor();
  api.createPost=async()=>({id:888,topicId:100,postNumber:19,replyToPostNumber:7});
  page.getUIContext=()=>({getPromptAction:()=>({showToast:()=>{throw new Error('host detached');}})});
  page.changeDraft('确认成功'); await page.submit();
  assert.deepEqual(submitted,[19]); assert.equal(done.length,1);
  assert.equal(saved.has(key),false);
});

test('integrity: two topic reply drafts survive paste-close, reopen and an unknown result without automatic replay', async () => {
  const {page,api,session,saved,dialogs,writes}=await openFloor();
  const parts=['主题甲\n合成粘贴  ','主题乙\n🙂\n段落'];
  for (let n=0;n<2;n++) {
    if (n) { page.topicId=101; page.presentationShown(); await settle(); }
    page.changeDraft(parts[n]); page.requestClose(); dialogs[n].primaryButton.action(); await settle();
    assert.equal(saved.get('draft_7_'+(100+n)+'_7_0'),parts[n]);
  }
  page.topicId=100; page.presentationShown(); await settle();
  assert.equal(page.draft,parts[0]);
  api.createPost=async(...args)=>{writes.push(args); throw new cancellation.ForumApiError(cancellation.ForumErrorKind.UnknownResult,0,'回复结果未确认');};
  await page.submit();
  assert.equal(page.draft,parts[0]);
  assert.match(page.error,/未确认/);
  page.changeDraft('继续修改'); page.presentationHidden(); await settle();
  page.presentationShown(); await settle();
  assert.equal(page.draft,'继续修改'); assert.equal(writes.length,1);
  assert.deepEqual(writes[0].slice(0,3),[100,parts[0],7]);
  session.user={id:9}; session.revision++; page.accountChanged();
  assert.equal(page.draft,''); assert.equal(saved.get('draft_7_100_7_0'),'继续修改');
  assert.equal(saved.get('draft_7_101_7_0'),parts[1]);
  assert.equal(writes.length,1);
});

test('integrity: a permission response for another topic or edit floor blocks the write and keeps the text', async () => {
  for (const edit of [false,true]) {
    const {page,api,saved,key,writes}=await openFloor({edit});
    if (edit) {
      api.fetchPosts=async()=>[{id:401,postNumber:8,topicId:100,canEdit:true}];
      api.updatePost=async(...values)=>{writes.push(values); return {id:401,topicId:100,postNumber:7};};
    } else {
      api.fetchTopic=async()=>({id:101,title:'别的主题',canReply:true});
    }
    page.changeDraft('不应提交到别处'); await page.submit();
    assert.equal(writes.length,0);
    assert.equal(saved.get(key),'不应提交到别处');
  }
});

function editorCallback(page, method) {
  const component=source('pages/ComposerPage');
  const line=component.split('\n').find(line=>line.includes('.onChange(') && line.includes('this.'+method+'(value)'));
  assert.ok(line);
  const binding=line.slice(line.indexOf('.onChange(')+10,line.indexOf(').id('));
  const compiled=load('export function handler() {return '+binding+';}');
  return compiled.handler.call(page);
}
test('integrity: old input callbacks cannot put private text back after the account changes', async () => {
  const {page,session,saved}=runtime({creatingTopic:true});
  page.presentationShown();await settle();
  const handlers=['changeDraft','changeTags','changeTopicTitle'].map(name=>editorCallback(page,name));
  session.user={id:9};session.revision++;page.accountChanged();
  for(const handler of handlers) handler('旧输入');
  assert.deepEqual([page.draft,page.tagsText,page.newTopicTitle],['','','']);
  assert.equal(saved.has('draft_topic_9'),false);
});
test('integrity: a delayed paste callback from a dismissed sheet cannot overwrite another topic', async () => {
  const {page,saved}=await openFloor();
  const old=editorCallback(page,'changeDraft');
  old('主题甲的回复');
  page.presentationHidden();await settle();
  page.topicId=101;page.presentationShown();await settle();
  editorCallback(page,'changeDraft')('主题乙的回复');
  old('主题甲的迟到输入');
  page.presentationHidden();await settle();
  assert.equal(saved.get('draft_7_100_7_0'),'主题甲的回复');
  assert.equal(saved.get('draft_7_101_7_0'),'主题乙的回复');
});

test('integrity: a completed edit removes only the target while an undo removes its provisional copy', async () => {
  for (const submit of [true,false]) {
    const {page,api,saved,key,submitted,replyKey}=await openFloor({edit:true});
    const body=editorCallback(page,'changeDraft');
    body('临时改写'); await page.saveDraft();
    assert.equal(saved.get(key),'临时改写');
    if (submit) {
      api.updatePost=async(id,raw)=>{assert.equal(id,401);assert.equal(raw,'临时改写');return {id,topicId:100,postNumber:7};};
      await page.submit();assert.deepEqual(submitted,[7]);
    } else {
      body('已公开的原文');page.requestClose();await settle();
      assert.deepEqual(submitted,[]);
    }
    assert.equal(saved.has(key),false);
    assert.equal(saved.get(replyKey),'previously saved draft');
  }
});

test('upgrade: closing an unchanged draft with an unavailable category preserves its stored snapshot', async () => {
  for (const action of ['close', 'hide', 'account']) {
    const savedDraft = JSON.stringify({ version: 1, title: '', categoryId: 4, tags: '', raw: '' });
    const { page, permissions, session, saved, key, writes, puts } = runtime({ creatingTopic: true, savedDraft });
    permissions.categories = [{ id: 9, name: '不同分类' }];
    page.presentationShown(); await settle();
    assert.equal(page.categoryId, 0);
    assert.equal(page.canSubmit, false);
    page.changeTopicTitle(''); page.changeTags('');
    if (action === 'close') page.requestClose();
    if (action === 'hide') page.presentationHidden();
    if (action === 'account') { session.user = { id: 70 }; session.revision++; page.accountChanged(); }
    await settle();
    assert.equal(saved.get(key), savedDraft, action);
    assert.equal(saved.has('draft_topic_70'), false);
    assert.deepEqual(puts, []);
    assert.deepEqual(writes, []);
  }
});

test('upgrade: temporarily unavailable categories cannot replace a restored draft until the user edits it', async () => {
  const { page, permissions, saved, key } = runtime({ creatingTopic: true });
  const original = saved.get(key);
  permissions.categories = [{ id: 9, name: '其他分类' }];
  page.presentationShown(); await settle();
  assert.equal(page.categoryId, 0);
  assert.equal(await page.saveDraft(), true);
  assert.equal(saved.get(key), original);
  page.changeCategory(0); page.changeDraft('新的本机文字');
  await page.saveDraft();
  const next = JSON.parse(saved.get(key));
  assert.equal(next.categoryId, 9);
  assert.equal(next.raw, '新的本机文字');
});

test('cross review: a reply receipt cannot identify the original post, the parent or an earlier floor', async () => {
  for (const number of [1, 6, 7]) {
    const { page, api, saved, key, submitted, done } = await openFloor();
    api.createPost = async () => ({ id: 401, topicId: 100, postNumber: number, replyToPostNumber: 7 });
    page.changeDraft('retain my unconfirmed reply');
    await page.submit();
    assert.deepEqual([submitted, done], [[], []], String(number));
    assert.equal(saved.get(key), 'retain my unconfirmed reply');
    assert.match(page.error, /未确认/);
  }
});

test('independent QA: a first floor cannot acknowledge a new top-level reply; the next valid receipt can', async () => {
  const {page,api,done,submitted,saved,key}=runtime();
  page.presentationShown();
  await settle();
  page.changeDraft('reply without a parent');
  api.createPost=async()=>({id:777,topicId:100,postNumber:1,replyToPostNumber:0});
  await page.submit();
  assert.deepEqual(submitted,[]);
  assert.equal(done.length,0);
  assert.equal(saved.get(key),'reply without a parent');
  api.createPost=async()=>({id:778,topicId:100,postNumber:2,replyToPostNumber:0});
  await page.submit();
  assert.deepEqual(submitted,[2]);
  assert.equal(done.length,1);
  assert.equal(saved.has(key),false);
});
