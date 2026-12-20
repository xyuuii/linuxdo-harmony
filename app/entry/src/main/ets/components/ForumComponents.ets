import { TopicListItem } from '../models/ForumModels';
import { forumSession } from '../models/ForumSession';
import { NativeForumImage } from './NativeForumImage';
import { formatCount } from '../services/ForumPresentation';
import { PINNED_PREVIEW_COUNT, visiblePinnedTopics, TopicRowSummary, topicRowSummary, compactTopicTime } from '../services/TopicFeedPresentation';

@ComponentV2
export struct ForumAvatar {
  @Param name: string = '';
  @Param url: string = '';
  @Param avatarSize: number = 34;
  build() {
    Stack() {
      Text(this.name.length > 0 ? this.name.substring(0, 1).toUpperCase() : 'L')
        .fontSize(this.avatarSize * 0.4).fontWeight(FontWeight.Medium).fontColor($r('app.color.accent'))
      if (this.url.startsWith('https://')) {
        NativeForumImage({ url: this.url, fit: ImageFit.Cover, previewImageAspectRatio: 0,
          ownerId: forumSession.user?.id || 0, accessibleLabel: this.name }).width('100%').height('100%')
      }
    }.width(this.avatarSize).height(this.avatarSize).backgroundColor($r('app.color.selected_background'))
      .borderRadius(this.avatarSize / 2).clip(true).accessibilityText(this.name)
  }
}

@ComponentV2
export struct TopicRow {
  @Param item: TopicListItem | undefined = undefined;
  @Param excerpt: string = '';
  @Param compact: boolean = false;
  @Param highContrast: boolean = false;
  @Event onOpen: (id: number) => void = (): void => {};

  @Computed
  get summary(): TopicRowSummary { return topicRowSummary(this.item); }

  build() {
    if (this.item !== undefined) {
      Column({ space: this.compact ? 5 : 8 }) {
        Row({ space: 8 }) {
          if (this.item.topic.pinned && !this.compact) {
            SymbolGlyph($r('sys.symbol.pin')).fontSize(13).fontColor([$r('app.color.accent')])
          }
          Text(this.item.topic.title).fontSize(this.compact ? 14 : 16)
            .fontWeight(this.summary.finished ? FontWeight.Normal : FontWeight.Medium)
            .fontColor(this.summary.finished && !this.highContrast ? $r('app.color.text_secondary') : $r('app.color.text_primary'))
            .lineHeight(this.compact ? 20 : 23).layoutWeight(1).maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.summary.badge) {
            Text(this.summary.badge).fontSize(11).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.accent')).backgroundColor($r('app.color.selected_background'))
              .borderRadius(6).padding({ left: 6, right: 6, top: 3, bottom: 3 })
              .constraintSize({ maxWidth: '50%' }).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.width('100%').alignItems(VerticalAlign.Top)
        if (this.excerpt.length > 0) {
          Text(this.excerpt).fontSize(13).fontColor($r('app.color.text_secondary')).lineHeight(19).maxLines(2)
            .width('100%').textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        Row({ space: 6 }) {
          if (!this.compact && this.item.authorUsername) {
            ForumAvatar({ name: this.item.authorUsername, url: this.item.avatarUrl, avatarSize: 18 })
          }
          if (this.item.category !== undefined) {
            Row().width(6).height(6).borderRadius(2)
              .backgroundColor(/^#?[0-9A-Fa-f]{6}$/.test(this.item.category.color) ?
                '#' + this.item.category.color.replace('#', '') : $r('app.color.accent'))
          }
          Row({ space: 4 }) {
            Text(this.summary.metadata).fontSize(12).fontColor($r('app.color.text_secondary'))
              .minFontSize('12vp').maxFontSize(12)
              .flexShrink(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.summary.otherTags > 0) {
              Text(`+${this.summary.otherTags}`).fontSize(11).fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.text_secondary')).flexShrink(0)
            }
          }.layoutWeight(1)
          Row({ space: 4 }) {
            SymbolGlyph($r('sys.symbol.message')).fontSize(12).fontColor([$r('app.color.text_secondary')])
            Text(formatCount(this.item.topic.replyCount)).fontSize(12).fontColor($r('app.color.text_secondary'))
              .constraintSize({ maxWidth: 52 }).minFontSize('11vp').maxFontSize(12).maxLines(1)
          }
          Text(compactTopicTime(this.item.topic.lastPostedAt || this.item.topic.createdAt))
            .fontSize(12).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.End)
            .constraintSize({ minWidth: 34, maxWidth: 48 }).minFontSize('11vp').maxFontSize(12).maxLines(1)
        }.width('100%')
      }.width('100%').padding({ left: 3, right: 3, top: this.compact ? 8 : 13, bottom: this.compact ? 8 : 13 })
        .alignItems(HorizontalAlign.Start).border({ width: { bottom: 0.5 }, color: $r('app.color.divider') })
        .id(this.compact ? `pinned_topic_${this.item.topic.id}` : `topic_${this.item.topic.id}`)
        .accessibilityGroup(true).accessibilityText(this.excerpt ? this.summary.accessible + '，' + this.excerpt : this.summary.accessible)
        .onClick(() => { if (this.item !== undefined) { this.onOpen(this.item.topic.id); } })
    }
  }
}

@ComponentV2
export struct PinnedTopicsBlock {
  @Param highContrast: boolean = false;
  @Param items: TopicListItem[] = [];
  @Event onOpen: (id: number) => void = (): void => {};
  @Local expanded: boolean = false;

  build() {
    Column({ space: 0 }) {
      Row({ space: 6 }) {
        SymbolGlyph($r('sys.symbol.pin')).fontSize(13).fontColor([$r('app.color.accent')])
        Text(`置顶 · ${this.items.length}`).fontSize(12).fontColor($r('app.color.text_secondary')).layoutWeight(1)
        if (this.items.length > PINNED_PREVIEW_COUNT) {
          Button(this.expanded ? '收起' : `展开 ${this.items.length} 条`, { type: ButtonType.Normal })
            .fontSize(12).fontColor($r('app.color.accent')).backgroundColor(Color.Transparent)
            .height(44).padding({ left: 8, right: 0 }).id('pinned_topics_toggle')
            .accessibilityText(this.expanded ? '收起置顶话题' : `展开全部 ${this.items.length} 条置顶话题`)
            .onClick(() => { this.expanded = !this.expanded; })
        }
      }.width('100%').constraintSize({ minHeight: 32 })
      ForEach(visiblePinnedTopics(this.items, this.expanded), (item: TopicListItem) => {
        TopicRow({ item: item, compact: true, highContrast: this.highContrast, onOpen: this.onOpen })
      }, (item: TopicListItem): string => JSON.stringify(item))
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 3, right: 3 })
      .id('pinned_topics_block')
  }
}

@ComponentV2
export struct ForumErrorView {
  @Param message: string = '';
  @Param needsVerification: boolean = false;
  @Event onRetry: () => void = (): void => {};
  @Event onVerify: () => void = (): void => {};
  @Param compact: boolean = false;

  @LocalBuilder
  actionButton() {
    Button(this.needsVerification ? '打开网页登录或验证' : '重试', { type: ButtonType.Capsule })
      .fontColor($r('app.color.on_accent')).backgroundColor($r('app.color.accent')).height(48)
      .onClick(() => { if (this.needsVerification) { this.onVerify(); } else { this.onRetry(); } })
  }

  build() {
    if (this.compact) {
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center, alignItems: ItemAlign.Center }) {
        Text(this.message).fontSize(15).fontColor($r('app.color.text_secondary')).lineHeight(24)
          .textAlign(TextAlign.Center).padding({ top: 8, bottom: 8 }).margin({ right: 8 })
        this.actionButton()
      }.width('100%').padding({ top: 12, bottom: 12 })
    } else {
      Column({ space: 16 }) {
        SymbolGlyph($r('sys.symbol.wifi')).fontSize(32).fontColor([$r('app.color.text_secondary')])
        Text(this.message).fontSize(15).fontColor($r('app.color.text_secondary'))
          .lineHeight(24).textAlign(TextAlign.Center)
        this.actionButton()
      }.width('100%').padding(28).constraintSize({ minHeight: 220 })
    }
  }
}
