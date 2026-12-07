import { webview } from '@kit.ArkWeb';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { forumApi, RequestCancellation } from '../services/ForumApi';
import { DOH_PRESETS, DohAttempt, DohPreset } from '../services/AutomaticDns';
import { forumDns, ForumDnsSettings, normalizeDohEndpoint, restoreSelectedWebDns,
  saveForumDns, startProbeWebDns, useAutomaticDns } from '../services/DnsSettings';
import {
  CONNECTION_PROBE_URL, CONNECTION_CONTROL_URL, CONNECTION_PROBE_DOH, connectionTraceScript,
  browserTraceSummary, probeNativeConnection
} from '../services/ConnectionProbe';

@ComponentV2
export struct ConnectionProbePage {
  @Param topInset: number = 0;
  @Param bottomInset: number = 0;
  @Event onDnsChanged: () => void = (): void => {};
  @Local busy: boolean = false;
  @Local webEnabled: boolean = false;
  @Local nativeResult: string = '尚未检测';
  @Local browserResult: string = '尚未检测';
  @Local mode: string = '';
  @Local control: boolean = false;
  @Local dns: ForumDnsSettings = forumDns;
  @Local editCustom: boolean = false;
  @Local showDiagnostics: boolean = false;
  @Local inputEndpoint: string | undefined = undefined;
  @Local settingsError: string = '';
  private controller: webview.WebviewController = new webview.WebviewController();
  private cancellation: RequestCancellation | undefined = undefined;
  private timer: number = 0;
  private nativeDone: boolean = false;
  private browserDone: boolean = false;
  private reading: boolean = false;
  private openingEndpoint: string = forumApi.dnsEndpoint;

  private isPreset(endpoint: string): boolean {
    return DOH_PRESETS.some((preset: DohPreset): boolean => preset.endpoint === endpoint);
  }

  private resolverStatus(endpoint: string): string {
    const result: DohAttempt | undefined = this.dns.attempts.find((attempt: DohAttempt): boolean => attempt.endpoint === endpoint);
    let status: string = '';
    if (result?.status === 'failed') { status = '未通过'; }
    else if (result?.status === 'challenge') { status = `需验证 · ${result.elapsedMs} ms`; }
    else if (result?.status === 'ech') { status = `仅解析 · ${result.elapsedMs} ms`; }
    else if (result) { status = `${result.elapsedMs} ms`; }
    if (this.dns.endpoint !== endpoint) { return status; }
    const selection: string = this.dns.automatic ? '自动' : '已选';
    return status ? `${selection} · ${status}` : selection;
  }

  private leave(): void {
    this.stop();
    if (this.openingEndpoint !== this.dns.endpoint) {
      this.openingEndpoint = this.dns.endpoint;
      this.onDnsChanged();
    }
  }

  private saveEndpoint(input: string): void {
    let endpoint: string;
    try { endpoint = normalizeDohEndpoint(input); }
    catch { this.settingsError = '请输入有效的 HTTPS DoH 地址'; return; }
    try {
      const context: common.UIAbilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext;
      saveForumDns(context, endpoint);
    } catch { this.settingsError = '未能应用 DNS 设置，请重试'; return; }
    this.inputEndpoint = undefined;
    this.editCustom = false;
    this.settingsError = '';
  }

  private selectAutomatic(): void {
    this.inputEndpoint = undefined;
    this.editCustom = false;
    this.settingsError = '';
    useAutomaticDns(this.getUIContext().getHostContext() as common.UIAbilityContext);
  }

  private restoreDns(): void {
    try { restoreSelectedWebDns(); }
    catch (error) {
      const code: number = (error as BusinessError).code;
      this.settingsError = '未能恢复 DNS 设置，请重新保存。';
      hilog.warn(0x0000, 'LinuxDoConnection', 'DNS reset failed (code %{public}d)', Number.isFinite(code) ? code : -1);
    }
  }

  private stop(): void {
    if (this.cancellation !== undefined) {
      this.cancellation.cancel();
      this.restoreDns();
    }
    this.cancellation = undefined;
    clearTimeout(this.timer);
    this.webEnabled = false;
    this.busy = false;
  }

  private complete(): void {
    if (!this.nativeDone || !this.browserDone) { return; }
    this.cancellation = undefined;
    clearTimeout(this.timer);
    this.webEnabled = false;
    this.busy = false;
    this.restoreDns();
    hilog.info(0x0000, 'LinuxDoConnection', 'mode=%{public}s native=%{public}s browser=%{public}s',
      this.mode, this.nativeResult, this.browserResult);
  }

  private async start(doh: boolean, control: boolean = false): Promise<void> {
    if (this.busy) { return; }
    this.stop();
    forumApi.cancelSessionRecovery();
    this.control = control;
    const endpoint: string = this.dns.endpoint || CONNECTION_PROBE_DOH;
    const preset: DohPreset | undefined = DOH_PRESETS.find((item: DohPreset): boolean => item.endpoint === endpoint);
    const savedMode: string = this.dns.automatic ? '自动 DoH' : preset?.name || '自定义 DoH';
    const resolver: string = doh ? (this.dns.endpoint ? savedMode : '阿里公共 DNS') : '系统 DNS';
    this.mode = (control ? 'Cloudflare 对照站点' : '社区') + ' · ' + resolver;
    this.busy = true;
    this.nativeResult = '检测中…'; this.browserResult = '检测中…';
    this.nativeDone = false; this.browserDone = false; this.reading = false;
    const token: RequestCancellation = new RequestCancellation();
    this.cancellation = token;
    try {
      startProbeWebDns(doh ? endpoint : '');
    } catch (error) {
      const code: number = (error as BusinessError).code;
      hilog.warn(0x0000, 'LinuxDoConnection', 'DNS configuration failed (code %{public}d)', Number.isFinite(code) ? code : -1);
      this.browserResult = '当前设备无法配置检测所需的 DNS';
      this.browserDone = true;
    }
    // A fresh, private Web never receives the normal forum session.
    this.controller = new webview.WebviewController();
    this.webEnabled = !this.browserDone;
    this.timer = setTimeout((): void => {
      if (this.cancellation !== token || this.browserDone) { return; }
      this.browserResult = '网页检测超时'; this.browserDone = true;
      this.complete();
    }, 12000);
    let result: string = '连接未完成';
    try { result = await probeNativeConnection(doh, token, control, endpoint); } catch { /* No unhandled native capability errors. */ }
    if (this.cancellation !== token || token.isCancelled) { return; }
    this.nativeResult = result; this.nativeDone = true;
    this.complete();
  }

  private async pageFinished(): Promise<void> {
    const token: RequestCancellation | undefined = this.cancellation;
    if (!token || token.isCancelled || this.browserDone || this.reading) { return; }
    try {
      if (this.controller.getUrl() !== (this.control ? CONNECTION_CONTROL_URL : CONNECTION_PROBE_URL)) { return; }
    } catch { return; }
    this.reading = true;
    try {
      const raw: string = await this.controller.runJavaScript(connectionTraceScript(this.control));
      if (this.cancellation !== token || token.isCancelled || this.browserDone) { return; }
      this.browserResult = browserTraceSummary(raw, this.control);
    } catch {
      if (this.cancellation !== token || token.isCancelled || this.browserDone) { return; }
      this.browserResult = '未取得网页握手回执';
    }
    this.browserDone = true;
    this.complete();
  }

  build() {
    NavDestination() {
      Scroll() {
        Column({ space: 12 }) {
          Row({ space: 8 }) {
            Text('加密 DNS').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
            Blank()
            Button(this.dns.checking ? '正在测速…' : '测速并自动选择', { type: ButtonType.Normal })
              .height(40).fontSize(14).borderRadius(12).backgroundColor($r('app.color.accent')).fontColor($r('app.color.on_accent'))
              .enabled(!this.busy && !this.dns.checking).id('auto_doh').onClick((): void => { this.selectAutomatic(); })
          }.width('100%')
          if (this.settingsError || this.dns.error) {
            Text(this.settingsError || this.dns.error).fontSize(14).fontColor($r('app.color.error'))
          }
          Column() {
            ForEach(DOH_PRESETS, (preset: DohPreset) => {
              Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
                Row({ space: 8 }) {
                  Text(preset.name).fontSize(15).fontColor($r('app.color.text_primary'))
                  Blank()
                  Text(this.resolverStatus(preset.endpoint)).fontSize(13)
                    .fontColor(this.dns.endpoint === preset.endpoint ? $r('app.color.accent') : $r('app.color.text_secondary'))
                }.width('100%').padding({ left: 12, right: 12 })
              }.width('100%').height(44).enabled(!this.busy).accessibilitySelected(this.dns.endpoint === preset.endpoint)
                .id(`doh_preset_${preset.endpoint.split('/')[2]}`).onClick((): void => { this.saveEndpoint(preset.endpoint); })
            }, (preset: DohPreset): string => preset.endpoint)
            if (this.dns.automatic && this.dns.endpoint && !this.isPreset(this.dns.endpoint)) {
              Row({ space: 8 }) {
                Text(this.dns.endpoint.split('/')[2]).fontSize(16).fontColor($r('app.color.text_primary'))
                Blank()
                Text(this.resolverStatus(this.dns.endpoint)).fontSize(13).fontColor($r('app.color.accent'))
              }.width('100%').height(44).padding({ left: 12, right: 12 })
            }
          }.width('100%').backgroundColor($r('app.color.surface')).borderRadius(16)
          Row({ space: 8 }) {
            Button('系统 DNS', { buttonStyle: !this.dns.endpoint ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.TEXTUAL })
              .enabled(!this.busy).onClick((): void => { this.saveEndpoint(''); }).id('reset_doh')
            Button('自定义 DoH', { buttonStyle: !this.dns.automatic && !!this.dns.endpoint && !this.isPreset(this.dns.endpoint) ?
              ButtonStyleMode.EMPHASIZED : ButtonStyleMode.TEXTUAL }).enabled(!this.busy).id('custom_doh')
              .onClick((): void => { this.editCustom = !this.editCustom; this.settingsError = ''; })
          }.width('100%')
          if (this.editCustom || (!this.dns.automatic && this.dns.endpoint && !this.isPreset(this.dns.endpoint))) {
            Row({ space: 8 }) {
              TextInput({ text: this.inputEndpoint ?? (this.isPreset(this.dns.endpoint) ? '' : this.dns.endpoint),
                placeholder: 'HTTPS DoH 地址' }).layoutWeight(1).enabled(!this.busy).maxLength(2048).id('doh_endpoint')
                .onChange((value: string): void => { this.inputEndpoint = value; this.settingsError = ''; })
              Button('保存').enabled(!this.busy && (this.inputEndpoint?.trim().length ?? 0) > 0).id('save_doh')
                .onClick((): void => { this.saveEndpoint(this.inputEndpoint ?? ''); })
            }.width('100%')
          }
          Column() {
            Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
              Row() {
                Text('连接诊断').fontSize(15).fontColor($r('app.color.text_primary'))
                Blank()
                SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(12).fontColor([$r('app.color.text_secondary')])
                  .rotate({ angle: this.showDiagnostics ? 180 : 0 })
              }.width('100%').padding({ left: 12, right: 12 })
            }.width('100%').height(44).id('connection_diagnostics')
              .onClick((): void => { this.showDiagnostics = !this.showDiagnostics; })
            if (this.showDiagnostics) {
              Row({ space: 4 }) {
                Button('系统 DNS', { buttonStyle: ButtonStyleMode.TEXTUAL }).layoutWeight(1).height(44).enabled(!this.busy)
                  .onClick(() => { void this.start(false); }).id('connection_probe_system')
                Button('加密 DNS', { buttonStyle: ButtonStyleMode.TEXTUAL }).layoutWeight(1).height(44).enabled(!this.busy)
                  .onClick(() => { void this.start(true); }).id('connection_probe_doh')
                Button('内核对照', { buttonStyle: ButtonStyleMode.TEXTUAL }).layoutWeight(1).height(44).enabled(!this.busy)
                  .onClick(() => { void this.start(true, true); }).id('connection_probe_control')
              }.width('100%')
              if (this.mode) {
                Column({ space: 6 }) {
                  Text(this.mode).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
                  Text(`原生请求：${this.nativeResult}`).fontSize(13).fontColor($r('app.color.text_secondary')).id('connection_probe_native')
                  Text(`网页内核：${this.browserResult}`).fontSize(13).fontColor($r('app.color.text_secondary')).id('connection_probe_browser')
                }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 12, right: 12, bottom: 12 })
              }
            }
          }.width('100%').backgroundColor($r('app.color.surface')).borderRadius(16)
          if (this.webEnabled) {
            Web({ src: this.control ? CONNECTION_CONTROL_URL : CONNECTION_PROBE_URL, controller: this.controller, incognitoMode: true })
              .width(1).height(1).visibility(Visibility.Hidden)
              .javaScriptAccess(true).fileAccess(false).domStorageAccess(false).mixedMode(MixedMode.None)
              .onPageEnd(() => { void this.pageFinished(); })
              .onLoadIntercept((event: OnLoadInterceptEvent) => {
                return event.data.isMainFrame() && event.data.getRequestUrl() !== (this.control ? CONNECTION_CONTROL_URL : CONNECTION_PROBE_URL);
              })
          }
        }.width('100%').constraintSize({ maxWidth: 600 }).padding(16).alignItems(HorizontalAlign.Start)
      }.width('100%').height('100%').align(Alignment.Top)
    }.title('连接设置与检测').padding({ top: this.topInset, bottom: this.bottomInset })
      .backgroundColor($r('app.color.page_background'))
      .onHidden(() => { this.leave(); })
      .onDisAppear(() => { this.leave(); })
  }
}
