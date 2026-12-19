import { preferences } from '@kit.ArkData';

export interface TopicPin {
  id: number;
  title: string;
  floor: number;
}

const PIN_LIMIT: number = 40;

function cleanPin(pin: TopicPin): TopicPin | undefined {
  if (!pin || !Number.isSafeInteger(pin.id) || pin.id < 1 ||
    !Number.isSafeInteger(pin.floor) || pin.floor < 1 || typeof pin.title !== 'string') { return undefined; }
  const title: string = pin.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120);
  return title ? { id: pin.id, title: title, floor: pin.floor } : undefined;
}

function readPins(value: preferences.ValueType): TopicPin[] {
  if (typeof value !== 'string') { throw new Error('固定话题格式异常'); }
  const decoded: TopicPin[] = JSON.parse(value) as TopicPin[];
  if (!Array.isArray(decoded)) { throw new Error('固定话题格式异常'); }
  const result: TopicPin[] = [];
  const seen: Set<number> = new Set<number>();
  for (const raw of decoded) {
    const pin: TopicPin | undefined = cleanPin(raw);
    if (pin === undefined || seen.has(pin.id)) { continue; }
    seen.add(pin.id);
    result.push(pin);
    if (result.length === PIN_LIMIT) { break; }
  }
  return result;
}

/** One instance per navigation stack. A late save belongs to the owner who requested it. */
@ObservedV2
export class TopicPins {
  @Trace ownerId: number = -1;
  @Trace entries: TopicPin[] = [];
  @Trace ready: boolean = false;
  @Trace busy: boolean = false;
  @Trace error: string = '';
  private revision: number = 0;
  private tail: Promise<void> = Promise.resolve();
  private open: () => Promise<preferences.Preferences>;

  constructor(open: () => Promise<preferences.Preferences>) { this.open = open; }

  find(owner: number, id: number): TopicPin | undefined {
    if (!this.ready || owner !== this.ownerId) { return undefined; }
    return this.entries.find((pin: TopicPin): boolean => pin.id === id);
  }

  load(owner: number): Promise<void> {
    if (!Number.isSafeInteger(owner) || owner < 0 || (owner === this.ownerId && (this.ready || !this.error))) {
      return this.tail;
    }
    const revision: number = ++this.revision;
    this.ownerId = owner;
    this.ready = false;
    this.busy = false;
    this.error = '';
    this.entries = [];
    this.tail = this.tail.then(async (): Promise<void> => {
      try {
        const store: preferences.Preferences = await this.open();
        const entries: TopicPin[] = readPins(await store.get(`pins_${owner}`, '[]'));
        if (revision !== this.revision) { return; }
        this.entries = entries;
        this.ready = true;
      } catch {
        if (revision === this.revision) { this.error = '无法读取固定话题'; }
      }
    });
    return this.tail;
  }

  setPinned(owner: number, pin: TopicPin, pinned: boolean): Promise<void> {
    return this.update(owner, pin, pinned ? 'add' : 'remove');
  }

  rememberFloor(owner: number, pin: TopicPin): Promise<void> {
    return this.update(owner, pin, 'move');
  }

  private update(owner: number, input: TopicPin, action: string): Promise<void> {
    const pin: TopicPin | undefined = cleanPin(input);
    const awaitingLoad: boolean = action === 'move' && !this.ready && !this.error;
    if (owner !== this.ownerId || (!this.ready && !awaitingLoad) || pin === undefined || (action !== 'move' && this.busy)) {
      return this.tail;
    }
    const revision: number = this.revision;
    const manual: boolean = action !== 'move';
    if (manual) { this.busy = true; this.error = ''; }
    this.tail = this.tail.then(async (): Promise<void> => {
      // A quick exit can precede the initial read. Only update a pin that the same load actually found.
      if (awaitingLoad && (revision !== this.revision || this.find(owner, pin.id) === undefined)) { return; }
      try {
        const store: preferences.Preferences = await this.open();
        const key: string = `pins_${owner}`;
        const previous: preferences.ValueType = await store.get(key, '[]');
        const entries: TopicPin[] = readPins(previous);
        const index: number = entries.findIndex((entry: TopicPin): boolean => entry.id === pin.id);
        if (action === 'move') {
          // A queued scroll callback must never bring back an unpinned topic.
          if (index < 0 || (entries[index].floor === pin.floor && entries[index].title === pin.title)) { return; }
          entries[index] = pin;
        } else if (action === 'remove') {
          if (index >= 0) { entries.splice(index, 1); }
        } else {
          if (index >= 0) { entries.splice(index, 1); }
          if (entries.length >= PIN_LIMIT) {
            if (revision === this.revision) { this.error = '固定话题已满，请先取消一项'; }
            return;
          }
          entries.unshift(pin);
        }
        await store.put(key, JSON.stringify(entries));
        try { await store.flush(); }
        catch {
          // Preferences exposes put() in memory before flush() confirms persistence.
          await store.put(key, previous);
          throw new Error('固定话题写入失败');
        }
        if (revision !== this.revision) { return; }
        this.entries = entries;
        this.error = '';
      } catch {
        if (revision === this.revision) { this.error = manual ? '固定话题更新失败，请重试' : '续读位置保存失败'; }
      } finally {
        if (manual && revision === this.revision) { this.busy = false; }
      }
    });
    return this.tail;
  }
}
