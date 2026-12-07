import { http } from '@kit.NetworkKit';
import { RequestCancellation } from './ForumApi';

export const DNS_DIRECTORY_URL: string =
  'https://raw.githubusercontent.com/disposable/public-dns/main/txt/resolvers-doh.txt';
export const BOOTSTRAP_DOH: string = 'https://cloudflare-dns.com/dns-query';
const COMMUNITY_DOH: string = 'https://i4cm5lqxfu.cloudflare-gateway.com/dns-query';
const EDGE_DOH: string = 'https://edge.1molchuan.top/linuxdo';
const DIRECTORY_LIMIT: number = 96 * 1024;
const PROVIDER_URL: RegExp = /^https:\/\/(cloudflare-dns\.com|dns\.quad9\.net|dns\.google)\/[A-Za-z0-9_~./-]+$/;

export interface DohPreset { name: string; endpoint: string; }
export const DOH_PRESETS: DohPreset[] = [
  { name: 'Cloudflare', endpoint: BOOTSTRAP_DOH },
  { name: 'Google', endpoint: 'https://dns.google/dns-query' },
  { name: 'Quad9', endpoint: 'https://dns.quad9.net/dns-query' },
  { name: 'Edge 社区', endpoint: EDGE_DOH },
  { name: '社区 Gateway', endpoint: COMMUNITY_DOH }
];

export function trustedAutomaticDoh(endpoint: string): boolean {
  return endpoint === COMMUNITY_DOH || endpoint === EDGE_DOH ||
    (endpoint.length <= 512 && !endpoint.includes('..') && PROVIDER_URL.test(endpoint));
}

function directoryEndpoints(body: string): string[] {
  const endpoints: string[] = [];
  const hosts: Set<string> = new Set<string>();
  if (body.length > DIRECTORY_LIMIT) { return endpoints; }
  for (const line of body.split('\n')) {
    const endpoint: string = line.trim();
    if (!trustedAutomaticDoh(endpoint)) { continue; }
    const host: string = endpoint.split('/')[2];
    if (!hosts.has(host)) { hosts.add(host); endpoints.push(endpoint); }
  }
  return endpoints;
}

async function publicRequest(address: string, options: http.HttpRequestOptions,
  token: RequestCancellation): Promise<http.HttpResponse | undefined> {
  if (token.isCancelled) { return undefined; }
  let request: http.HttpRequest | undefined = undefined;
  const cancel: () => void = (): void => {
    try { request?.destroy(); } catch { /* NetworkKit may already have released a failed request. */ }
  };
  try {
    request = http.createHttp();
    token.onCancel(cancel);
    return await request.request(address, options);
  }
  catch { return undefined; }
  finally {
    token.offCancel(cancel);
    if (!token.isCancelled) { cancel(); }
  }
}

export interface DohAttempt {
  endpoint: string;
  status: 'reachable' | 'ech' | 'challenge' | 'failed';
  elapsedMs: number;
}

export interface AutomaticDohResult { best?: DohAttempt; attempts: DohAttempt[]; }

function isChallenge(response: http.HttpResponse): boolean {
  try {
    const headers: Record<string, string | string[]> = typeof response.header === 'string' ?
      JSON.parse(response.header) as Record<string, string | string[]> :
      response.header as Record<string, string | string[]>;
    return headers !== undefined && Object.keys(headers).some((key: string): boolean =>
      key.toLowerCase() === 'cf-mitigated' && String(headers[key]).trim().toLowerCase() === 'challenge');
  } catch { return false; }
}

async function probeDoh(endpoint: string, token: RequestCancellation): Promise<DohAttempt> {
  const started: number = Date.now();
  const response = await publicRequest('https://linux.do/', {
    method: http.RequestMethod.HEAD, usingCache: false, maxRedirects: 0, maxLimit: 8192,
    dnsOverHttps: endpoint, connectTimeout: 3000, readTimeout: 3000
  }, token);
  if (response?.responseCode === 403 && isChallenge(response)) {
    return { endpoint: endpoint, status: 'challenge', elapsedMs: Math.max(1, Date.now() - started) };
  }
  if (response && response.responseCode >= 200 && response.responseCode < 400) {
    return { endpoint: endpoint, status: 'reachable', elapsedMs: Math.max(1, Date.now() - started) };
  }
  return { endpoint: endpoint, status: 'failed', elapsedMs: 0 };
}

function bestAttempt(attempts: DohAttempt[], current: string): DohAttempt | undefined {
  let best: DohAttempt | undefined = undefined;
  for (const attempt of attempts) {
    if (attempt.status === 'failed') { continue; }
    if (!best || (attempt.status === 'reachable' && best.status !== 'reachable') ||
      (attempt.status === 'ech' && best.status === 'challenge') ||
      (attempt.status === best.status && (attempt.elapsedMs < best.elapsedMs ||
        (attempt.elapsedMs === best.elapsedMs && attempt.endpoint === current)))) {
      best = attempt;
    }
  }
  return best;
}

// linux.do. IN HTTPS (RFC 8484 wire format, transaction ID zero).
const HTTPS_QUERY: Uint8Array = new Uint8Array([0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0,
  5, 108, 105, 110, 117, 120, 2, 100, 111, 0, 0, 65, 0, 1]);

function nameEnd(bytes: Uint8Array, start: number, limit: number): number {
  let cursor: number = start;
  while (cursor < limit) {
    const length: number = bytes[cursor++];
    if (length === 0) { return cursor; }
    if (length >= 192) { return cursor < limit ? cursor + 1 : -1; }
    if (length > 63) { break; }
    cursor += length;
  }
  return -1;
}

function hasForumEch(data: ArrayBuffer): boolean {
  const bytes: Uint8Array = new Uint8Array(data);
  const view: DataView = new DataView(data);
  if (bytes.length < HTTPS_QUERY.length || view.getUint16(0) !== 0 ||
    (view.getUint16(2) & 0xfa0f) !== 0x8000 || view.getUint16(4) !== 1) { return false; }
  for (let i: number = 12; i < HTTPS_QUERY.length; i++) {
    if (bytes[i] !== HTTPS_QUERY[i]) { return false; }
  }
  let cursor: number = HTTPS_QUERY.length;
  const answerCount: number = view.getUint16(6);
  for (let i: number = 0; i < answerCount; i++) {
    const header: number = nameEnd(bytes, cursor, bytes.length);
    if (header < 0 || header + 10 > bytes.length) { return false; }
    const owner: number = cursor;
    const start: number = header + 10;
    const end: number = start + view.getUint16(header + 8);
    if (end > bytes.length) { return false; }
    cursor = end;
    const sameName: boolean = (header === owner + 2 && view.getUint16(owner) === 0xc00c) ||
      (header === owner + 10 && bytes.slice(owner, header).every((byte: number, index: number): boolean =>
        byte === HTTPS_QUERY[12 + index]));
    if (!sameName || view.getUint16(header) !== 65 || view.getUint16(header + 2) !== 1 ||
      start + 3 > end || view.getUint16(start) === 0) { continue; }
    let parameter: number = nameEnd(bytes, start + 2, end);
    while (parameter >= 0 && parameter + 4 <= end) {
      const key: number = view.getUint16(parameter);
      const length: number = view.getUint16(parameter + 2);
      parameter += 4;
      if (parameter + length > end) { break; }
      if (key === 5 && length > 2 && view.getUint16(parameter) === length - 2) { return true; }
      parameter += length;
    }
  }
  return false;
}

async function tryWebCandidate(attempt: DohAttempt, token: RequestCancellation): Promise<DohAttempt> {
  const started: number = Date.now();
  const result = await publicRequest(attempt.endpoint, {
    method: http.RequestMethod.POST, extraData: HTTPS_QUERY.buffer,
    header: { 'Accept': 'application/dns-message', 'Content-Type': 'application/dns-message' },
    expectDataType: http.HttpDataType.ARRAY_BUFFER, usingCache: false, maxRedirects: 0,
    maxLimit: 8192, connectTimeout: 2500, readTimeout: 2500
  }, token);
  if (result?.responseCode === 200 && result.result instanceof ArrayBuffer && hasForumEch(result.result)) {
    // This verifies the DNS record used by ArkWeb, not a successful forum page load.
    return { endpoint: attempt.endpoint, status: 'ech', elapsedMs: Math.max(1, Date.now() - started) };
  }
  return attempt;
}

async function fetchDirectory(token: RequestCancellation): Promise<string[]> {
  // Use system DNS for the optional directory, even when the previous forum resolver is unreachable.
  const response = await publicRequest(DNS_DIRECTORY_URL, {
    method: http.RequestMethod.GET, expectDataType: http.HttpDataType.STRING, header: { 'Accept': 'text/plain' },
    usingCache: false, maxRedirects: 0, maxLimit: DIRECTORY_LIMIT, connectTimeout: 2500, readTimeout: 3000
  }, token);
  return response?.responseCode === 200 && typeof response.result === 'string' ?
    directoryEndpoints(response.result) : [];
}

export async function selectAutomaticDoh(current: string, token: RequestCancellation): Promise<AutomaticDohResult> {
  const candidates: string[] = DOH_PRESETS.map((preset: DohPreset): string => preset.endpoint);
  if (trustedAutomaticDoh(current) && !candidates.includes(current)) { candidates.push(current); }
  if (token.isCancelled) { return { attempts: [] }; }
  let attempts: DohAttempt[] = await Promise.all(candidates.map((endpoint: string): Promise<DohAttempt> =>
    probeDoh(endpoint, token)));
  if (token.isCancelled) { return { attempts: [] }; }
  let best: DohAttempt | undefined = bestAttempt(attempts, current);
  if (best?.status !== 'reachable') {
    const published: string[] = await fetchDirectory(token);
    if (token.isCancelled) { return { attempts: [] }; }
    const alternatives: DohAttempt[] = await Promise.all(published.filter((endpoint: string): boolean =>
      !candidates.includes(endpoint)).map((endpoint: string): Promise<DohAttempt> => probeDoh(endpoint, token)));
    if (token.isCancelled) { return { attempts: [] }; }
    attempts = attempts.concat(alternatives);
    best = bestAttempt(attempts, current);
  }
  if (best?.status !== 'reachable') {
    // NetworkKit can fail a TLS handshake that ArkWeb succeeds at with ECH.
    attempts = await Promise.all(attempts.map((attempt: DohAttempt): Promise<DohAttempt> => tryWebCandidate(attempt, token)));
    if (token.isCancelled) { return { attempts: [] }; }
    best = bestAttempt(attempts, current);
  }
  return { best: best, attempts: attempts };
}
