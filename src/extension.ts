import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AntigravityClient, QuotaBucket, QuotaSnapshot } from './antigravityClient';
import {
  DisplayMode,
  Lang,
  formatCountdown,
  formatLocalTime,
  formatPct,
  getTranslations,
  resolveLang,
} from './i18n';
import { buildWebviewHtml } from './webviewHtml';

interface Config {
  refreshIntervalSeconds: number;
  displayMode: DisplayMode;
  showSecondaryGroupInStatusBar: boolean;
  lowQuotaWarningThreshold: number;
  lang: Lang;
}

function readConfig(): Config {
  const cfg = vscode.workspace.getConfiguration('antigravityLimits');
  return {
    refreshIntervalSeconds: Math.max(5, cfg.get<number>('refreshIntervalSeconds', 10)),
    displayMode: cfg.get<DisplayMode>('displayMode', 'remaining'),
    showSecondaryGroupInStatusBar: cfg.get<boolean>('showSecondaryGroupInStatusBar', true),
    lowQuotaWarningThreshold: Math.max(0, cfg.get<number>('lowQuotaWarningThreshold', 15)),
    lang: resolveLang(cfg.get<string>('language', 'auto')),
  };
}

function makeBarSvg(remainingFraction: number, width = 10): string {
  const filled = Math.round(Math.max(0, Math.min(1, remainingFraction)) * width);
  const color = getStatusColor(remainingFraction);
  const emptyColor = '#3f3f46';
  const step = 11;
  const r = 3.6;
  const svgW = width * step;
  const circles = Array.from({ length: width }, (_, i) => {
    const cx = i * step + r + 1;
    const fill = i < filled ? color : emptyColor;
    return `<circle cx="${cx}" cy="6" r="${r}" fill="${fill}"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="12" viewBox="0 0 ${svgW} 12">${circles}</svg>`;
  const b64 = Buffer.from(svg, 'utf8').toString('base64');
  return `<img src="data:image/svg+xml;base64,${b64}" width="${svgW}" height="12" />`;
}

function getStatusColor(remainingFraction: number): string {
  const pct = remainingFraction * 100;
  if (pct <= 10) return '#fb7185';
  if (pct <= 25) return '#fbbf24';
  return '#6ee7b7';
}

interface StatusSegment {
  text: string;
  color?: string;
}

class LimitsMonitorController implements vscode.Disposable {
  private readonly client = new AntigravityClient();
  private statusItems: vscode.StatusBarItem[] = [];
  private sidebarView: vscode.WebviewView | null = null;
  private dashboardPanel: vscode.WebviewPanel | null = null;

  private snapshot: QuotaSnapshot | null = null;
  private lastError: string | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private conversationWatcher: fs.FSWatcher | null = null;
  private burstTimers: NodeJS.Timeout[] = [];
  private isRefreshing = false;
  private warnedBuckets = new Set<string>();

  constructor(private readonly context: vscode.ExtensionContext) {
    this.syncStatusItems([{ text: '$(pulse) Limits: ...' }], '');
  }

  public attachSidebar(view: vscode.WebviewView): void {
    this.sidebarView = view;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((msg) => this.handleWebviewMessage(msg));
    view.onDidDispose(() => {
      this.sidebarView = null;
    });
    this.renderViews();
  }

  public openDashboard(): void {
    const cfg = readConfig();
    const t = getTranslations(cfg.lang);

    if (this.dashboardPanel) {
      this.dashboardPanel.reveal(vscode.ViewColumn.One);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'antigravityLimitsDashboard',
      t.title,
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.dashboardPanel = panel;
    panel.webview.onDidReceiveMessage((msg) => this.handleWebviewMessage(msg));
    panel.onDidDispose(() => {
      this.dashboardPanel = null;
    });
    this.renderViews();
  }

  public async toggleDisplayMode(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('antigravityLimits');
    const current = cfg.get<DisplayMode>('displayMode', 'remaining');
    const next: DisplayMode = current === 'remaining' ? 'used' : 'remaining';
    await cfg.update('displayMode', next, vscode.ConfigurationTarget.Global);
    this.renderAll();
  }

  public async toggleLanguage(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('antigravityLimits');
    const current = resolveLang(cfg.get<string>('language', 'auto'));
    const next: Lang = current === 'es' ? 'en' : 'es';
    await cfg.update('language', next, vscode.ConfigurationTarget.Global);
    this.renderAll();
  }

  public start(): void {
    this.restartTimer();
    this.startConversationWatcher();
    void this.refresh();
  }

  private clearBurstTimers(): void {
    for (const t of this.burstTimers) clearTimeout(t);
    this.burstTimers = [];
  }

  private getQuotaSignature(snap: QuotaSnapshot | null): string {
    if (!snap) return '';
    return snap.groups
      .flatMap((g) => g.buckets.map((b) => `${b.bucketId}:${b.remainingFraction}`))
      .join('|');
  }

  private startConversationWatcher(): void {
    const convDir = path.join(os.homedir(), '.gemini', 'antigravity', 'conversations');
    try {
      if (!fs.existsSync(convDir)) return;
      this.conversationWatcher = fs.watch(convDir, () => {
        this.clearBurstTimers();
        const baseline = this.getQuotaSignature(this.snapshot);
        for (const delayMs of [1500, 4000, 8000]) {
          const timer = setTimeout(async () => {
            await this.refresh();
            if (this.getQuotaSignature(this.snapshot) !== baseline) {
              this.clearBurstTimers();
            }
          }, delayMs);
          this.burstTimers.push(timer);
        }
      });
      this.conversationWatcher.on('error', () => {
        // Ignore transient watcher errors
      });
    } catch {
      // Fallback gracefully to polling timer
    }
  }

  public restartTimer(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    const { refreshIntervalSeconds } = readConfig();
    this.refreshTimer = setInterval(() => {
      void this.refresh();
    }, refreshIntervalSeconds * 1000);
  }

  public async refresh(): Promise<void> {
    if (this.isRefreshing) return;
    this.isRefreshing = true;
    try {
      this.snapshot = await this.client.fetchQuota();
      this.lastError = null;
      this.checkLowQuotaWarnings();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      this.isRefreshing = false;
      this.renderAll();
    }
  }

  private async handleWebviewMessage(msg: { type?: string }): Promise<void> {
    if (msg?.type === 'refresh') {
      await this.refresh();
    } else if (msg?.type === 'toggleMode') {
      await this.toggleDisplayMode();
    } else if (msg?.type === 'toggleLang') {
      await this.toggleLanguage();
    }
  }

  private checkLowQuotaWarnings(): void {
    const cfg = readConfig();
    if (cfg.lowQuotaWarningThreshold <= 0 || !this.snapshot) return;
    const t = getTranslations(cfg.lang);

    for (const group of this.snapshot.groups) {
      for (const bucket of group.buckets) {
        const remPct = Math.round(bucket.remainingFraction * 100);
        const key = `${bucket.bucketId}:${bucket.resetTime ?? ''}`;
        if (remPct <= cfg.lowQuotaWarningThreshold && !this.warnedBuckets.has(key)) {
          this.warnedBuckets.add(key);
          const winLabel = bucket.window === '5h' ? t.fiveHourShort : t.weeklyShort;
          const msg = t.lowQuotaWarning
            .replace('{group}', group.displayName)
            .replace('{window}', winLabel)
            .replace('{pct}', String(remPct));
          void vscode.window.showWarningMessage(msg);
        } else if (remPct > cfg.lowQuotaWarningThreshold) {
          this.warnedBuckets.delete(key);
        }
      }
    }
  }

  public renderAll(): void {
    this.renderStatusBar();
    this.renderViews();
  }

  private syncStatusItems(
    segments: StatusSegment[],
    tooltip: vscode.MarkdownString | string,
    backgroundColor?: vscode.ThemeColor
  ): void {
    const basePriority = 110;
    while (this.statusItems.length < segments.length) {
      const idx = this.statusItems.length;
      const item = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Right,
        basePriority - idx
      );
      item.command = 'antigravityLimits.openDashboard';
      this.statusItems.push(item);
    }

    for (let i = 0; i < this.statusItems.length; i++) {
      const item = this.statusItems[i];
      if (i < segments.length) {
        item.text = segments[i].text;
        item.color = segments[i].color;
        item.backgroundColor = backgroundColor;
        item.tooltip = tooltip;
        item.show();
      } else {
        item.hide();
      }
    }
  }

  private renderStatusBar(): void {
    const cfg = readConfig();
    const t = getTranslations(cfg.lang);

    if (!this.snapshot) {
      this.syncStatusItems(
        [{ text: this.lastError ? '$(warning) Limits: Offline' : '$(pulse) Limits: ...' }],
        this.lastError ?? t.loading,
        this.lastError ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined
      );
      return;
    }

    const groups = this.snapshot.groups;
    const primary = groups.find((g) => /gemini/i.test(g.displayName)) ?? groups[0];
    const secondary = groups.find((g) => g !== primary);

    const segments: StatusSegment[] = [];
    const appendGroup = (g: typeof primary | undefined, prefix: string, isFirst: boolean): void => {
      if (!g) return;
      const b5h = g.buckets.find((b) => b.window === '5h');
      const bWk = g.buckets.find((b) => b.window === 'weekly');
      if (!b5h && !bWk) return;

      const lead = isFirst ? `$(pulse) ${prefix}` : `| ${prefix}`;
      if (b5h) {
        segments.push({ text: `${lead} ${t.fiveHourShort}:` });
        segments.push({
          text: `${formatPct(b5h.remainingFraction, cfg.displayMode)}%`,
          color: getStatusColor(b5h.remainingFraction),
        });
      }
      if (bWk) {
        segments.push({ text: b5h ? `· ${t.weeklyShort}:` : `${lead} ${t.weeklyShort}:` });
        segments.push({
          text: `${formatPct(bWk.remainingFraction, cfg.displayMode)}%`,
          color: getStatusColor(bWk.remainingFraction),
        });
      }
    };

    appendGroup(primary, 'G', true);
    if (cfg.showSecondaryGroupInStatusBar) {
      appendGroup(secondary, 'C/GPT', segments.length === 0);
    }

    this.syncStatusItems(segments, this.buildTooltip(this.snapshot, cfg));
  }

  private buildTooltip(snapshot: QuotaSnapshot, cfg: Config): vscode.MarkdownString {
    const t = getTranslations(cfg.lang);
    const md = new vscode.MarkdownString('', true);
    md.isTrusted = true;
    md.supportHtml = true;

    const header = snapshot.tierName ? `**${t.title}** · \`${snapshot.tierName}\`` : `**${t.title}**`;
    md.appendMarkdown(`${header}\n\n`);

    for (const group of snapshot.groups) {
      md.appendMarkdown(`**${group.displayName}**\n`);
      for (const b of group.buckets) {
        const pct = formatPct(b.remainingFraction, cfg.displayMode);
        const winLabel = b.window === '5h' ? t.fiveHour : b.window === 'weekly' ? t.weekly : b.displayName;
        const reset = formatCountdown(b.resetTime, cfg.lang);
        const local = formatLocalTime(b.resetTime, cfg.lang);
        const bar = makeBarSvg(b.remainingFraction);
        md.appendMarkdown(
          `- ${winLabel}: ${bar} **${pct}%** (${t.resetsIn} ${reset}${local ? ` · ${local}` : ''})\n`
        );
      }
      md.appendMarkdown('\n');
    }

    md.appendMarkdown(`*${t.clickToOpen}*`);
    return md;
  }

  private renderViews(): void {
    const cfg = readConfig();
    if (this.sidebarView) {
      this.sidebarView.webview.html = buildWebviewHtml({
        snapshot: this.snapshot,
        error: this.lastError,
        mode: cfg.displayMode,
        lang: cfg.lang,
        isSidebar: true,
      });
    }
    if (this.dashboardPanel) {
      this.dashboardPanel.webview.html = buildWebviewHtml({
        snapshot: this.snapshot,
        error: this.lastError,
        mode: cfg.displayMode,
        lang: cfg.lang,
        isSidebar: false,
      });
    }
  }

  public dispose(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.clearBurstTimers();
    if (this.conversationWatcher) this.conversationWatcher.close();
    for (const item of this.statusItems) item.dispose();
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const controller = new LimitsMonitorController(context);
  context.subscriptions.push(controller);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('antigravityLimits.sidebarView', {
      resolveWebviewView(webviewView) {
        controller.attachSidebar(webviewView);
      },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityLimits.openDashboard', () => {
      controller.openDashboard();
    }),
    vscode.commands.registerCommand('antigravityLimits.refresh', () => {
      void controller.refresh();
    }),
    vscode.commands.registerCommand('antigravityLimits.toggleDisplayMode', () => {
      void controller.toggleDisplayMode();
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityLimits')) {
        controller.restartTimer();
        controller.renderAll();
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        void controller.refresh();
      }
    })
  );

  controller.start();
}

export function deactivate(): void {}
