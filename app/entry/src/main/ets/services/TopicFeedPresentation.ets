import { TopicListItem } from '../models/ForumModels';

export interface TopicFeedSections { pinned: TopicListItem[]; topics: TopicListItem[]; }
export const PINNED_PREVIEW_COUNT: number = 3;

export interface TopicRowSummary {
  metadata: string;
  otherTags: number;
  badge: string;
  finished: boolean;
  accessible: string;
}

function distinctTags(item: TopicListItem): string[] {
  const names: Set<string> = new Set<string>();
  const tags: string[] = [];
  if (item.category?.name) { names.add(item.category.name.trim().toLowerCase()); }
  item.topic.tags.forEach((value: string): void => {
    const tag: string = value.trim().replace(/^#+/, '').trim();
    if (tag && !names.has(tag.toLowerCase())) {
      names.add(tag.toLowerCase());
      tags.push(tag);
    }
  });
  return tags;
}

export function topicMetadata(item: TopicListItem, tags: string[] = distinctTags(item)): string {
  const values: string[] = [];
  if (item.category?.name) { values.push(item.category.name); }
  return values.concat(tags.slice(0, 2)).join(' · ') || item.authorUsername || item.topic.lastPosterUsername;
}

/** Missing/deleted floors make the difference between two floor numbers an unreliable unread count. */
export function topicRowSummary(item?: TopicListItem): TopicRowSummary {
  if (item === undefined) { return { metadata: '', otherTags: 0, badge: '', finished: false, accessible: '' }; }
  const tags: string[] = distinctTags(item);
  const topic = item.topic;
  const last: number = topic.lastReadPostNumber ?? 0;
  const highest: number = topic.highestPostNumber ?? 0;
  const unread: number = topic.unreadPosts ?? 0;
  const hasRead: boolean = Number.isSafeInteger(last) && last > 0;
  const hasRange: boolean = Number.isSafeInteger(highest) && highest > 0;
  const counted: boolean = Number.isSafeInteger(unread) && unread > 0;
  const finished: boolean = !topic.unseen && !counted && hasRead && hasRange && last >= highest;
  const badge: string = counted ? `${unread > 999 ? '999+' : unread} 未读` :
    topic.unseen ? '新' : hasRead && hasRange && last < highest ? `读至 #${last}` : '';
  const label: string = counted ? `${unread} 条未读` : finished ? '已读' : badge === '新' ? '新话题' :
    badge ? `读至第 ${last} 楼` : '';
  const metadata: string = topicMetadata(item, tags);
  const text: string[] = [topic.pinned ? '置顶' : '', topic.title, label, metadata];
  if (tags.length > 2) { text.push(tags.slice(2).join('、')); }
  if (item.authorUsername && item.authorUsername !== metadata) { text.push(item.authorUsername); }
  text.push(`${topic.replyCount} 条回复`, compactTopicTime(topic.lastPostedAt || topic.createdAt));
  return { metadata: metadata, otherTags: Math.max(0, tags.length - 2), badge: badge, finished: finished,
    accessible: text.filter((part: string): boolean => !!part).join('，') };
}

export function compactTopicTime(value: string): string {
  const millis: number = Date.parse(value);
  if (!Number.isFinite(millis)) { return ''; }
  const minutes: number = Math.max(0, Math.floor((Date.now() - millis) / 60000));
  if (minutes < 1) { return '刚刚'; }
  if (minutes < 60) { return `${minutes}分`; }
  if (minutes < 1440) { return `${Math.floor(minutes / 60)}小时`; }
  if (minutes < 10080) { return `${Math.floor(minutes / 1440)}天`; }
  const date: Date = new Date(millis);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/** Presentation grouping preserves the server order and does not alter pin/read state. */
export function splitTopicFeed(items: TopicListItem[]): TopicFeedSections {
  const pinned: TopicListItem[] = [];
  const topics: TopicListItem[] = [];
  const seen: Set<number> = new Set<number>();
  items.forEach((item: TopicListItem): void => {
    if (seen.has(item.topic.id)) { return; }
    seen.add(item.topic.id);
    if (item.topic.pinned) { pinned.push(item); }
    else { topics.push(item); }
  });
  return { pinned: pinned, topics: topics };
}

export function visiblePinnedTopics(items: TopicListItem[], expanded: boolean): TopicListItem[] {
  return expanded ? items : items.slice(0, PINNED_PREVIEW_COUNT);
}
