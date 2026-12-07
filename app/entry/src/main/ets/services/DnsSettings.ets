import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { url } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { CONNECTION_PROBE_DOH } from './ConnectionProbe';
import { BOOTSTRAP_DOH, DohAttempt, selectAutomaticDoh, trustedAutomaticDoh } from './AutomaticDns';
import { forumApi, RequestCancellation } from './ForumApi';

const AUTOMATIC: string = 'auto';
const DEFAULT_DNS_CHOICE: string = AUTOMATIC;
const ENDPOINT_KEY: string = 'endpoint';
const CACHE_KEY: string = 'auto_cache';
const DAY: number = 24 * 3600000;
const RETRY_DELAY: number = 15 * 60000;

@ObservedV2
export class ForumDnsSettings {
  @Trace automatic: boolean = false;
  @Trace endpoint: string = '';
  @Trace checking: boolean = false;
  @Trace error: string = '';
  @Trace attempts: DohAttempt[] = [];
}

export const forumDns: ForumDnsSettings = new ForumDnsSettings();
interface DnsCache { endpoint: string; refreshAfter: number; }
let refreshAfter: number = 0;
let activeRefresh: RequestCancellation | undefined = undefined;
let probingWeb: boolean = false;

export function normalizeDohEndpoint(input: string): string {
  const value: string = input.trim();
  if (!value) { return ''; }
  const address: string = value.replace(/\{\?dns\}$/, '');
  if (address.length <= 2048 && /^https:\/\/[^/?#]/i.test(address) && !/[\s\\#{}]/.test(address)) {
    try {
      const parsed: url.URL = new url.URL(address);
      if (parsed.hostname && !parsed.username && !parsed.password && !address.split('/')[2].includes('@')) {
        return parsed.href;
      }
    } catch { /* Report a field error without including the supplied URL. */ }
  }
  throw new Error('请输入有效的 HTTPS DoH 地址');
}

function applyWebDns(endpoint: string): void {
  webview.WebviewController.setHttpDns(endpoint ? webview.SecureDnsMode.SECURE_ONLY : webview.SecureDnsMode.OFF,
    endpoint || CONNECTION_PROBE_DOH);
}

export function startProbeWebDns(endpoint: string): void {
  applyWebDns(endpoint);
  probingWeb = true;
}

export function restoreSelectedWebDns(): void {
  probingWeb = false;
  applyWebDns(forumDns.endpoint);
}

function dnsStore(context: common.UIAbilityContext): preferences.Preferences {
  return preferences.getPreferencesSync(context, { name: 'forum_dns' });
}

function readCache(store: preferences.Preferences): DnsCache {
  try {
    const data: preferences.ValueType = store.getSync(CACHE_KEY, '');
    if (typeof data === 'string' && data) {
      const cached: DnsCache = JSON.parse(data) as DnsCache;
      if (cached && typeof cached.endpoint === 'string' && trustedAutomaticDoh(cached.endpoint)) {
        return { endpoint: cached.endpoint, refreshAfter: Number.isFinite(cached.refreshAfter) &&
          cached.refreshAfter <= Date.now() + DAY ? cached.refreshAfter : 0 };
      }
    }
  } catch { /* Ignore an unreadable cache and use the bundled resolver. */ }
  return { endpoint: BOOTSTRAP_DOH, refreshAfter: 0 };
}

function setEndpoint(endpoint: string): void {
  if (!probingWeb) { applyWebDns(endpoint); }
  forumApi.dnsEndpoint = endpoint;
  forumDns.endpoint = endpoint;
}

export function restoreForumDns(context: common.UIAbilityContext): void {
  cancelAutomaticDns();
  try {
    const store = dnsStore(context);
    // Older releases stored either a manual URL or an explicit empty string for system DNS.
    const choice: preferences.ValueType = store.getSync(ENDPOINT_KEY, DEFAULT_DNS_CHOICE);
    forumDns.automatic = choice === AUTOMATIC;
    let endpoint: string;
    if (forumDns.automatic) {
      const cache: DnsCache = readCache(store);
      refreshAfter = cache.refreshAfter;
      endpoint = cache.endpoint;
    } else {
      refreshAfter = 0;
      endpoint = normalizeDohEndpoint(typeof choice === 'string' ? choice : '');
    }
    if (endpoint) { webview.WebviewController.initializeWebEngine(); }
    if (endpoint || forumDns.endpoint) { setEndpoint(endpoint); }
    forumDns.error = '';
  } catch {
    refreshAfter = 0;
    forumDns.error = '未能恢复 DNS 设置，请重新选择。';
  }
}

function saveChoice(store: preferences.Preferences, choice: string, endpoint: string, cache?: DnsCache): void {
  const previousChoice: preferences.ValueType = store.getSync(ENDPOINT_KEY, DEFAULT_DNS_CHOICE);
  const previousCache: preferences.ValueType = cache ? store.getSync(CACHE_KEY, '') : '';
  const previousEndpoint: string = forumDns.endpoint;
  if (endpoint !== previousEndpoint) { setEndpoint(endpoint); }
  try {
    store.putSync(ENDPOINT_KEY, choice);
    if (cache) { store.putSync(CACHE_KEY, JSON.stringify(cache)); }
    store.flushSync();
  } catch {
    try {
      store.putSync(ENDPOINT_KEY, previousChoice);
      if (cache) { store.putSync(CACHE_KEY, previousCache); }
    } finally { if (endpoint !== previousEndpoint) { setEndpoint(previousEndpoint); } }
    throw new Error('DNS 设置保存失败，请重试');
  }
  forumDns.automatic = choice === AUTOMATIC;
  forumDns.error = '';
}

export function saveForumDns(context: common.UIAbilityContext, input: string): string {
  const endpoint: string = normalizeDohEndpoint(input);
  saveChoice(dnsStore(context), endpoint, endpoint);
  cancelAutomaticDns();
  return endpoint;
}

export function useAutomaticDns(context: common.UIAbilityContext): void {
  void refreshAutomaticDns(context, true);
}

export function cancelAutomaticDns(): void {
  activeRefresh?.cancel();
  activeRefresh = undefined;
  forumDns.checking = false;
}

export async function refreshAutomaticDns(context: common.UIAbilityContext, requested: boolean = false): Promise<void> {
  if (activeRefresh || (!requested && (!forumDns.automatic || Date.now() < refreshAfter))) { return; }
  const token = new RequestCancellation();
  activeRefresh = token;
  forumDns.checking = true;
  forumDns.error = '';
  forumDns.attempts = [];
  try {
    const result = await selectAutomaticDoh(forumDns.endpoint, token);
    if (token.isCancelled) { return; }
    forumDns.attempts = result.attempts;
    if (!result.best) {
      refreshAfter = Date.now() + RETRY_DELAY;
      forumDns.error = '候选线路均未通过，已保留当前设置';
      return;
    }
    const nextCheck: number = Date.now() + (result.best.status === 'reachable' ? DAY : RETRY_DELAY);
    saveChoice(dnsStore(context), AUTOMATIC, result.best.endpoint,
      { endpoint: result.best.endpoint, refreshAfter: nextCheck });
    refreshAfter = nextCheck;
  } catch {
    if (!token.isCancelled) {
      refreshAfter = Date.now() + RETRY_DELAY;
      forumDns.error = '自动选择未完成，已保留当前设置';
    }
  } finally {
    if (activeRefresh === token) { activeRefresh = undefined; forumDns.checking = false; }
  }
}
