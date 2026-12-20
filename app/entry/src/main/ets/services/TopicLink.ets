export interface TopicLink { id: number; number: number; }

/** Accept complete HTTPS Discourse topic paths only. Never forward a share query to the reader. */
export function parseTopicLink(input: string): TopicLink | undefined {
  const url: string = input.trim();
  if (/[\s\\\u0000-\u001f\u007f]/.test(url)) { return undefined; }
  const match: RegExpExecArray | null =
    /^https:\/\/(?:www\.)?linux\.do(?::443)?\/t\/([^?#]+?)(?:[?#].*)?$/i.exec(url);
  if (match === null) { return undefined; }
  const parts: string[] = match[1].replace(/\/$/, '').split('/');
  if (!/^[0-9]+$/.test(parts[0])) {
    if (!/^(?:[0-9]+(?=[-_].))?(?:[a-zA-Z_\-\u0080-\uffff]|%[0-9a-fA-F]{2})(?:[a-zA-Z0-9_\-\u0080-\uffff]|%[0-9a-fA-F]{2})*$/.test(parts[0])) {
      return undefined;
    }
    parts.shift();
  }
  if (parts.length < 1 || parts.length > 2 || !parts.every((part: string): boolean => /^[1-9][0-9]*$/.test(part))) {
    return undefined;
  }
  const id: number = Number(parts[0]);
  const floor: number = parts.length === 2 ? Number(parts[1]) : 1;
  return Number.isSafeInteger(id) && Number.isSafeInteger(floor) ? { id: id, number: floor } : undefined;
}
