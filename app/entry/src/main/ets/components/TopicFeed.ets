import { Category, TopicListItem, TopicPage, TopicFeedFilter, topicFeedFilters, flattenCategories } from '../models/ForumModels';
import { forumApi, ForumApiError, ForumErrorKind, RequestCancellation, ReadPriority } from '../services/ForumApi';
import { AppearanceSettings } from '../models/AppearanceSettings';
import { TopicRow, PinnedTopicsBlock, ForumErrorView } from './ForumComponents';
import { splitTopicFeed, TopicFeedSections } from '../services/TopicFeedPresentation';
import { firstUnreadPostNumber, TOPIC_COLUMN_WIDTH, FEED_SIDE_PADDING } from '../services/ReadingPreferences';

@ComponentV2
export struct TopicFeed {
  @Param title: string = '最新';
  @Param categoryId: number = 0;
  @Param categorySlug: string = '';
  @Param browseCategoryId: number = 0;
  @Param tagName: string = '';
  @Param sortOrder: string = '';
  @Param topPeriod: string = 'weekly';
  @Param reloadSignal: number = 0;
  @Param connectionVersion: number = 0;
  @Param ownerId: number = 0;
  @Param refreshTopSignal: number = 0;
  @Param active: boolean = true;
  @Param foreground: boolean = true;
  @Param prefetch: boolean = false;
  @Param filterIndex: number = 0;
  @Param appearance: AppearanceSettings = new AppearanceSettings();
  @Param listScroller: Scroller = new Scroller();
  @Param topInset: number = 0;
  @Param bottomInset: number = 0;
  @Param immersiveTop: boolean = false;
  @Event onReadScroll: (offset: number, state: ScrollState, source: ScrollSource) => void = (): void => {};
  @Event onOpenTopic: (id: number, postNumber: number) => void = (): void => {};
  @Event onFirstPageLoaded: () => void = (): void => {};
  @Event onVerify: () => void = (): void => {};
  @Event onCategories: () => void = (): void => {};
  @Local items: TopicListItem[] = [];
  @Local page: number = 0;
  @Local hasMore: boolean = true;
  @Local busy: boolean = false;
  @Local refreshing: boolean = false;
  @Local loaded: boolean = false;
  @Local error: string = '';
  @Local needsVerification: boolean = false;
  @Local retrying: boolean = false;
  @Local generation: number = 0;
  private failedReset: boolean = true;
  private loadedOwner: number = -1;
  private loadedSession: number = -1;
  private request: RequestCancellation | undefined = undefined;
  private autoTimer: number = -1;
  private visible: boolean = false;
  private consumedRefreshTopSignal: number = 0;
  private pendingTopRefresh: boolean = false;
  private requestIsInitial: boolean = false;
  private checkingConnection: boolean = false;
  private queuedRead: ReadPriority | undefined = undefined;

  @Computed
  get sections(): TopicFeedSections { return splitTopicFeed(this.items); }

  private openItem(item: TopicListItem): void {
    this.onOpenTopic(item.topic.id, firstUnreadPostNumber(item.topic.lastReadPostNumber ?? 0,
      item.topic.highestPostNumber ?? item.topic.postsCount, this.appearance.openAtUnread));
  }

  private openPinned(id: number): void {
    const item: TopicListItem | undefined = this.sections.pinned.find((row: TopicListItem): boolean => row.topic.id === id);
    if (item !== undefined) { this.openItem(item); }
  }

  @Monitor('browseCategoryId', 'tagName', 'sortOrder', 'topPeriod')
  browseChanged(): void {
    this.onReload();
    try { this.listScroller.scrollEdge(Edge.Top); } catch (_) {}
  }

  @Monitor('refreshTopSignal', 'active')
  refreshLatestFromTop(): void {
    if (!this.visible || !this.active || !this.foreground || this.categoryId > 0 || this.retrying) {
      // A home refresh belongs only to the page selected when it was requested.
      this.consumedRefreshTopSignal = this.refreshTopSignal;
      this.pendingTopRefresh = false;
      return;
    }
    if (this.refreshTopSignal > this.consumedRefreshTopSignal) {
      this.consumedRefreshTopSignal = this.refreshTopSignal;
      // Use the native List edge so refresh always starts at the actual content origin.
      try { this.listScroller.scrollEdge(Edge.Top); } catch (_) {}
      this.pendingTopRefresh = true;
    }
    if (!this.pendingTopRefresh || this.busy) { return; }
    this.pendingTopRefresh = false;
    this.refreshing = true;
    void this.load(true, !!this.error);
  }

  private refreshFromPull(): void {
    // Setting refreshing from the tab signal may also emit native onRefreshing.
    if (!this.visible || !this.active || !this.foreground || this.busy) { return; }
    this.refreshing = true;
    void this.load(true, !!this.error);
  }

  // Bind the action to the failed request, including the original page direction.
  private retryAction(): () => void {
    const generation: number = this.generation;
    const owner: number = this.ownerId;
    return (): void => {
      if (!this.visible || !this.active || !this.foreground || this.busy || !this.error ||
        this.needsVerification || generation !== this.generation || owner !== this.ownerId) { return; }
      this.pendingTopRefresh = false;
      void this.load(this.failedReset, true);
    };
  }

  @Monitor('foreground')
  foregroundChanged(): void {
    if (!this.foreground) {
      this.pendingTopRefresh = false;
      this.consumedRefreshTopSignal = this.refreshTopSignal;
      if (this.retrying) { this.cancelRequest(); }
    }
    this.configureTimer();
  }

  private ensureInitialContent(): void {
    if (!this.visible || (!this.active && !this.prefetch)) { return; }
    if (!this.loaded && !this.busy && !this.error) { void this.load(true); }
    if (this.items.some((item: TopicListItem): boolean => item.topic.categoryId > 0 && item.category === undefined)) {
      void this.fillCategories(this.generation);
    }
  }

  private appear(): void {
    this.visible = true;
    this.refreshLatestFromTop();
    this.ensureInitialContent();
    this.configureTimer();
  }

  private resetRows(): void {
    this.items = []; this.page = 0; this.hasMore = true; this.loaded = false;
  }

  private cancelRequest(): void {
    // The old rows were retained only while the new endpoint was being checked.
    if (this.checkingConnection) { this.resetRows(); this.checkingConnection = false; }
    this.request?.cancel();
    this.request = undefined;
    this.queuedRead = undefined;
    this.retrying = false;
    this.generation++;
    this.busy = false;
    this.refreshing = false;
    this.requestIsInitial = false;
  }

  private disappear(): void {
    this.visible = false;
    this.cancelRequest();
    this.pendingTopRefresh = false;
    this.consumedRefreshTopSignal = this.refreshTopSignal;
    // Swiper may detach distant pages. Their data and native Scroller survive.
    this.configureTimer();
  }

  @Monitor('connectionVersion')
  connectionChanged(): void {
    // Keep an already successful page usable only for the same owner and session.
    if (this.visible && this.active && this.foreground && this.loaded && this.items.length > 0 &&
      !this.busy && !this.error && this.ownerId === this.loadedOwner &&
      this.loadedSession === forumApi.getSessionGeneration()) {
      void this.load(true, false, true);
    } else { this.onReload(); }
  }

  @Monitor('reloadSignal', 'ownerId')
  onReload(): void {
    this.cancelRequest();
    this.pendingTopRefresh = false;
    this.consumedRefreshTopSignal = this.refreshTopSignal;
    this.resetRows();
    this.error = ''; this.needsVerification = false;
    // Login/logout invalidates every cached page. Only the current page and its
    // prefetched neighbors start new-session requests immediately.
    this.ensureInitialContent();
  }

  @Monitor('active', 'prefetch', 'appearance.autoRefresh')
  onRefreshPolicy(): void {
    // A queued neighbor is no longer speculative once the reader selects it.
    if (this.active && this.queuedRead !== undefined) { this.queuedRead.prefetch = false; }
    if (!this.active) {
      this.pendingTopRefresh = false;
      this.consumedRefreshTopSignal = this.refreshTopSignal;
      // A neighboring page may finish its first prefetch. Background refreshes
      // and pagination never compete with the page the reader is using.
      if (this.retrying || !this.prefetch || !this.requestIsInitial) { this.cancelRequest(); }
    }
    this.refreshLatestFromTop();
    this.ensureInitialContent();
    this.configureTimer();
  }

  private configureTimer(): void {
    if (this.autoTimer >= 0) { clearInterval(this.autoTimer); this.autoTimer = -1; }
    if (this.visible && this.active && this.foreground && this.appearance.autoRefresh) {
      this.autoTimer = setInterval(() => {
        if (this.visible && this.active && this.foreground && !this.busy && !this.error) { void this.load(true); }
      }, 600000);
    }
  }

  private loadNextPage(): void {
    if (this.visible && this.active && this.loaded && this.hasMore && !this.busy && !this.error) {
      void this.load(false);
    }
  }

  private readScroll(offset: number, state: ScrollState, source: ScrollSource): ScrollResult {
    if (this.visible && this.active) { this.onReadScroll(offset, state, source); }
    return { offsetRemain: offset };
  }

  private async fillCategories(generation: number): Promise<void> {
    try {
      // This shares ForumApi's cache/in-flight request with category and reader pages.
      // Topic text is already visible; missing taxonomy must never block the feed.
      const categories: Category[] = flattenCategories(await forumApi.fetchCategories(false, undefined, true));
      if (this.generation !== generation) { return; }
      this.items = this.items.map((item: TopicListItem): TopicListItem => {
        return { topic: item.topic, authorUsername: item.authorUsername, avatarUrl: item.avatarUrl,
          category: categories.find((category: Category): boolean => category.id === item.topic.categoryId) };
      });
    } catch (_) {}
  }

  private async load(reset: boolean, retry: boolean = false, connectionRefresh: boolean = false): Promise<void> {
    if (!this.visible || (!this.active && (!this.prefetch || this.loaded || !reset))) { return; }
    if (this.busy && !reset) { return; }
    this.request?.cancel();
    const token: RequestCancellation = new RequestCancellation();
    this.request = token;
    const generation: number = ++this.generation;
    this.busy = true;
    this.requestIsInitial = reset && !this.loaded;
    this.checkingConnection = connectionRefresh;
    this.retrying = retry;
    this.queuedRead = { prefetch: this.requestIsInitial && this.prefetch && !this.active,
      interactive: this.active && (retry || (reset && this.refreshing)) };
    // Preserve the last failure until a retry succeeds, including when a page is hidden.
    if (!retry) { this.error = ''; this.needsVerification = false; }
    const page: number = reset ? 0 : this.page + 1;
    const filter: TopicFeedFilter = topicFeedFilters[this.filterIndex].value;
    try {
      const result: TopicPage = this.categoryId > 0 ?
        await forumApi.fetchCategoryTopics(this.categorySlug, this.categoryId, page, token) :
        await forumApi.fetchTopicFeed(filter, page, token, { categoryId: this.browseCategoryId,
          tagName: this.tagName, sortOrder: this.sortOrder, topPeriod: this.topPeriod }, this.queuedRead);
      if (this.generation !== generation) { return; }
      this.error = ''; this.needsVerification = false;
      const combined: TopicListItem[] = reset ? result.items : this.items.concat(result.items);
      const seen: Set<number> = new Set<number>();
      this.items = combined.filter((item: TopicListItem): boolean => {
        if (seen.has(item.topic.id)) { return false; }
        seen.add(item.topic.id); return true;
      });
      this.page = page;
      this.hasMore = result.hasMore;
      this.loadedOwner = this.ownerId;
      this.loadedSession = forumApi.getSessionGeneration();
      this.loaded = true;
      if (page === 0) { this.onFirstPageLoaded(); }
      if (this.items.some((item: TopicListItem): boolean => item.topic.categoryId > 0 && item.category === undefined)) {
        void this.fillCategories(generation);
      }
    } catch (error) {
      if (this.generation !== generation) { return; }
      this.pendingTopRefresh = false;
      if (connectionRefresh) { this.resetRows(); }
      this.failedReset = reset;
      this.error = error instanceof ForumApiError ? error.message : '话题暂时无法加载，请检查网络后重试。';
      this.needsVerification = error instanceof ForumApiError &&
        (error.kind === ForumErrorKind.VerificationRequired || error.kind === ForumErrorKind.AuthenticationRequired);
    } finally {
      if (this.generation === generation) {
        this.busy = false; this.refreshing = false; this.requestIsInitial = false; this.retrying = false;
        this.request = undefined;
        this.checkingConnection = false;
        this.queuedRead = undefined;
        this.refreshLatestFromTop();
      }
    }
  }

  @LocalBuilder
  loadingRow() {
    Column({ space: 11 }) {
      Row().height(17).width('88%').borderRadius(4).backgroundColor($r('app.color.divider')).opacity(0.6)
      Row().height(15).width('64%').borderRadius(4).backgroundColor($r('app.color.divider')).opacity(0.45)
      Row({ space: 9 }) {
        Row().width(20).height(20).borderRadius(10).backgroundColor($r('app.color.divider')).opacity(0.45)
        Row().width('36%').height(11).borderRadius(3).backgroundColor($r('app.color.divider')).opacity(0.4)
        Blank()
        Row().width(42).height(11).borderRadius(3).backgroundColor($r('app.color.divider')).opacity(0.4)
      }.width('100%')
    }.alignItems(HorizontalAlign.Start).width('100%').padding({ top: 20, bottom: 20, left: 3, right: 3 })
      .accessibilityGroup(true).accessibilityText('话题正在加载')
  }

  build() {
    Column() {
      Refresh({ refreshing: this.refreshing }) {
        List({ scroller: this.listScroller, space: 0 }) {
          if (this.categoryId === 0 && !this.immersiveTop && !this.tagName) {
            ListItem() {
              Row() {
                Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
                  Row({ space: 4 }) {
                    Text('浏览分类').fontSize(12).fontColor($r('app.color.accent'))
                    SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(10).fontColor([$r('app.color.accent')])
                  }
                }.height(42).padding({ left: 3, right: 12 }).backgroundColor(Color.Transparent)
                  .id('topic_browse_categories').onClick(() => { this.onCategories(); })
                Blank()
                Text(this.filterIndex === 4 ? '本周排行' : this.filterIndex === 1 ? '新话题' :
                  this.filterIndex === 2 ? '有未读回复的话题' : this.filterIndex === 3 ? '社区热门' : '最新动态')
                  .fontSize(11).fontColor($r('app.color.text_secondary')).padding({ right: 3 })
              }.width('100%').padding({ top: 3, bottom: 1 })
            }.width('100%').constraintSize({ maxWidth: TOPIC_COLUMN_WIDTH - 2 * FEED_SIDE_PADDING })
          }
          if (!this.loaded && this.items.length === 0 && !this.error) {
            ForEach([0, 1, 2, 3], (row: number) => {
              ListItem() { this.loadingRow() }.width('100%').constraintSize({ maxWidth: TOPIC_COLUMN_WIDTH - 2 * FEED_SIDE_PADDING })
            }, (row: number): string => `feed_loading_${row}`)
          }
          if (this.sections.pinned.length > 0) {
            ListItem() {
              PinnedTopicsBlock({ items: this.sections.pinned, highContrast: this.appearance.highContrast,
                onOpen: (id: number): void => { this.openPinned(id); } })
            }.width('100%').constraintSize({ maxWidth: TOPIC_COLUMN_WIDTH - 2 * FEED_SIDE_PADDING })
          }
          ForEach(this.sections.topics, (item: TopicListItem) => {
            ListItem() { TopicRow({ item: item, highContrast: this.appearance.highContrast, onOpen: (): void => { this.openItem(item); } }) }
              .width('100%').constraintSize({ maxWidth: TOPIC_COLUMN_WIDTH - 2 * FEED_SIDE_PADDING })
          }, (item: TopicListItem): string => JSON.stringify(item))
          ListItem() {
            if (this.retrying) {
              Row({ space: 10 }) {
                LoadingProgress().width(24).height(24)
                Text('正在重试…').fontSize(14).fontColor($r('app.color.text_secondary'))
              }.width('100%').justifyContent(FlexAlign.Center).padding(18).id('topic_retry_progress')
            } else if (this.error.length > 0) {
              ForumErrorView({ message: this.error, needsVerification: this.needsVerification, compact: this.immersiveTop,
                onRetry: this.retryAction(), onVerify: this.onVerify })
            } else if (this.busy && this.items.length > 0) {
              Row({ space: 12 }) {
                LoadingProgress().width(24).height(24)
                Text('正在加载话题').fontSize(14).fontColor($r('app.color.text_secondary'))
              }.justifyContent(FlexAlign.Center).width('100%').padding(24)
            } else if (this.items.length === 0 && this.loaded) {
              Text(this.filterIndex === 1 ? '暂时没有新话题' : this.filterIndex === 2 ? '你已读完所有关注的话题' : '这里还没有话题')
                .fontColor($r('app.color.text_secondary')).width('100%').textAlign(TextAlign.Center).padding(24)
            } else if (this.loaded && this.hasMore) {
              Button('加载更多', { type: ButtonType.Capsule }).width('100%').height(48)
                .backgroundColor($r('app.color.surface')).fontColor($r('app.color.accent')).onClick(() => { this.loadNextPage(); })
            } else if (this.loaded) {
              Text('已浏览全部话题').fontSize(13).fontColor($r('app.color.text_secondary'))
                .width('100%').textAlign(TextAlign.Center).padding(24)
            }
          }.width('100%').constraintSize({ maxWidth: TOPIC_COLUMN_WIDTH - 2 * FEED_SIDE_PADDING })
        }.width('100%').height('100%').alignListItem(ListItemAlign.Center)
        .padding({ left: FEED_SIDE_PADDING, right: FEED_SIDE_PADDING }).backgroundColor($r('app.color.surface')).id('topic_feed_list')
        .contentStartOffset(this.categoryId > 0 || this.immersiveTop ? this.topInset : 0)
        .contentEndOffset((this.categoryId > 0 ? 12 : 92) + this.bottomInset)
        .scrollBar(BarState.Off).onWillScroll((offset: number, state: ScrollState, source: ScrollSource): ScrollResult => {
          return this.readScroll(offset, state, source);
        })
        .onReachEnd(() => { this.loadNextPage(); })
      }.width('100%').layoutWeight(1).onRefreshing(() => { this.refreshFromPull(); })
    }.width('100%').height('100%').backgroundColor($r('app.color.surface'))
      .onAppear(() => { this.appear(); })
      .onDisAppear(() => { this.disappear(); })
  }
}
