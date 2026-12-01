import { QuotaSnapshot } from './antigravityClient';
import {
  DisplayMode,
  Lang,
  formatCountdown,
  formatLocalTime,
  formatPct,
  getTranslations,
} from './i18n';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getTone(remainingFraction: number): {
  color: string;
  glow: string;
} {
  const pct = remainingFraction * 100;
  if (pct <= 15) {
    return {
      color: '#fb7185',
      glow: 'rgba(251, 113, 133, 0.4)',
    };
  }
  if (pct <= 35) {
    return {
      color: '#fbbf24',
      glow: 'rgba(251, 191, 36, 0.38)',
    };
  }
  return {
    color: '#ff6a00',
    glow: 'rgba(255, 106, 0, 0.45)',
  };
}

function renderRing(remainingFraction: number, displayPct: number, label: string): string {
  const radius = 31;
  const circumference = 2 * Math.PI * radius;
  const fillFraction = Math.max(0, Math.min(1, displayPct / 100));
  const offset = circumference * (1 - fillFraction);
  const tone = getTone(remainingFraction);

  return `
    <div class="ring-wrap">
      <svg class="ring-svg" viewBox="0 0 76 76" aria-label="${escapeHtml(label)}">
        <circle class="ring-track" cx="38" cy="38" r="${radius}" />
        <circle
          class="ring-progress"
          cx="38"
          cy="38"
          r="${radius}"
          stroke="${tone.color}"
          stroke-dasharray="${circumference.toFixed(2)}"
          stroke-dashoffset="${offset.toFixed(2)}"
          style="filter: drop-shadow(0 0 6px ${tone.glow});"
        />
      </svg>
      <div class="ring-center">
        <span class="ring-pct">${displayPct}<small>%</small></span>
      </div>
    </div>
  `;
}

export function buildWebviewHtml(params: {
  snapshot: QuotaSnapshot | null;
  error: string | null;
  mode: DisplayMode;
  lang: Lang;
  isSidebar: boolean;
}): string {
  const { snapshot, error, mode, lang, isSidebar } = params;
  const t = getTranslations(lang);

  let bodyContent = '';

  if (error && !snapshot) {
    bodyContent = `
      <div class="hud-card error-card">
        <div class="error-icon">!</div>
        <h3>${escapeHtml(t.errorTitle)}</h3>
        <p class="muted">${escapeHtml(error)}</p>
        <button class="btn-accent" onclick="post('refresh')">${escapeHtml(t.retry)}</button>
      </div>
    `;
  } else if (!snapshot) {
    bodyContent = `
      <div class="hud-card loading-card">
        <div class="spinner"></div>
        <p class="muted">${escapeHtml(t.loading)}</p>
      </div>
    `;
  } else {
    const groupsHtml = snapshot.groups
      .map((group) => {
        const orderedBuckets = [...group.buckets].sort((a, b) => {
          if (a.window === b.window) return 0;
          if (a.window === 'weekly') return -1;
          if (b.window === 'weekly') return 1;
          return 0;
        });

        const bucketsHtml = orderedBuckets
          .map((b) => {
            const pct = formatPct(b.remainingFraction, mode);
            const tone = getTone(b.remainingFraction);
            const windowLabel =
              b.window === '5h' ? t.fiveHour : b.window === 'weekly' ? t.weekly : b.displayName;
            const countdown = formatCountdown(b.resetTime, lang);
            const localTime = formatLocalTime(b.resetTime, lang);

            return `
              <div class="bucket-card">
                ${renderRing(b.remainingFraction, pct, windowLabel)}
                <div class="bucket-info">
                  <div class="bucket-header">
                    <span class="bucket-title">${escapeHtml(windowLabel)}</span>
                  </div>
                  <div class="bar-track">
                    <div class="bar-fill" style="width:${pct}%; background:${tone.color}; box-shadow: 0 0 10px ${tone.glow};"></div>
                  </div>
                  <div class="bucket-meta">
                    <span>${escapeHtml(t.resetsIn)} <strong>${escapeHtml(countdown)}</strong></span>
                    ${localTime ? `<span class="muted">(${escapeHtml(localTime)})</span>` : ''}
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

        return `
          <details class="hud-card group-card" open>
            <summary class="group-summary">
              <div class="group-title-wrap">
                <h2>${escapeHtml(group.displayName)}</h2>
                ${group.description ? `<p class="group-desc">${escapeHtml(group.description)}</p>` : ''}
              </div>
              <span class="chevron">▾</span>
            </summary>
            <div class="buckets-stack">
              ${bucketsHtml}
            </div>
          </details>
        `;
      })
      .join('');

    const modelsHtml =
      snapshot.models.length > 0
        ? `
        <details class="hud-card models-card" open>
          <summary class="models-summary">
            <span class="models-title">${escapeHtml(t.modelsBreakdown)} (${snapshot.models.length})</span>
            <span class="chevron">▾</span>
          </summary>
          <div class="models-list">
            ${snapshot.models
              .map((m) => {
                const frac = m.remainingFraction ?? 1;
                const pct = formatPct(frac, mode);
                const tone = getTone(frac);
                return `
                  <div class="model-row">
                    <span class="model-name">${escapeHtml(m.label)}</span>
                    <div class="model-right">
                      <div class="mini-bar">
                        <div class="mini-bar-fill" style="width:${pct}%; background:${tone.color}; box-shadow: 0 0 6px ${tone.glow};"></div>
                      </div>
                      <span class="model-pct" style="color:${tone.color};">${pct}%</span>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </details>
      `
        : '';

    const locale = lang === 'es' ? 'es-AR' : 'en-US';
    const updatedTime = new Date(snapshot.fetchedAt).toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    bodyContent = `
      <div class="meta-strip">
        <div class="plan-wrap">
          ${snapshot.tierName ? `<span class="plan-badge">✦ ${escapeHtml(snapshot.tierName)}</span>` : ''}
          <span class="live-dot"><i></i>${escapeHtml(t.liveSync)}</span>
        </div>
      </div>
      <div class="groups-stack">
        ${groupsHtml}
      </div>
      ${modelsHtml}
      <footer class="hud-footer">
        <span class="muted">${escapeHtml(updatedTime)} · Hub :${snapshot.hubPort}</span>
        ${error ? `<span class="warn-inline">${escapeHtml(error)}</span>` : ''}
      </footer>
    `;
  }

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(t.title)}</title>
  <style>
    :root {
      --bg-base: #08080a;
      --card-bg: #0d0e12;
      --inner-bg: #121318;
      --border-subtle: rgba(255, 255, 255, 0.08);
      --border-orange: rgba(255, 106, 0, 0.32);
      --text-main: #f4f4f5;
      --text-muted: #9ca3af;
      --accent: #ff6a00;
      --accent-soft: #ff8c2a;
      --font-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif;
      --font-mono: 'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--font-sans);
      background-color: var(--bg-base);
      background-image:
        radial-gradient(circle at 14% 4%, rgba(255, 106, 0, 0.14), transparent 36%),
        radial-gradient(rgba(255, 115, 0, 0.09) 1px, transparent 1px);
      background-size: 100% 100%, 18px 18px;
      color: var(--text-main);
      padding: ${isSidebar ? '12px' : '22px'};
      min-height: 100vh;
      line-height: 1.45;
    }
    .container {
      max-width: ${isSidebar ? '100%' : '680px'};
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .header-block {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding-bottom: 12px;
      border-bottom: 1px solid rgba(255, 106, 0, 0.24);
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .brand-icon {
      width: 34px;
      height: 34px;
      border-radius: 8px;
      background: linear-gradient(135deg, #ff7b00, #ff5500);
      color: #08080a;
      display: grid;
      place-items: center;
      font-size: 16px;
      font-weight: 900;
      flex-shrink: 0;
      box-shadow: 0 0 18px rgba(255, 106, 0, 0.35);
    }
    .brand h1 {
      font-size: ${isSidebar ? '14px' : '17px'};
      font-weight: 800;
      letter-spacing: -0.02em;
      color: #ffffff;
    }
    .brand p {
      font-family: var(--font-mono);
      font-size: 10px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-top: 1px;
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    button {
      font-family: var(--font-mono);
      cursor: pointer;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: #121318;
      color: var(--text-main);
      border-radius: 7px;
      padding: 6px 12px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      transition: all 0.15s ease;
    }
    button:hover {
      border-color: rgba(255, 106, 0, 0.6);
      background: #181920;
      color: #ffffff;
    }
    .lang-btn {
      padding: 5px 11px;
      min-width: 40px;
    }
    .btn-accent {
      background: linear-gradient(135deg, #ff7b00, #ea580c);
      border-color: transparent;
      color: #08080a;
      padding: 7px 14px;
    }
    .btn-accent:hover {
      background: linear-gradient(135deg, #ff8c2a, #f97316);
      color: #08080a;
    }
    .meta-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .plan-wrap {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .plan-badge {
      font-family: var(--font-mono);
      background: rgba(255, 106, 0, 0.1);
      border: 1px solid rgba(255, 106, 0, 0.45);
      color: var(--accent-soft);
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .live-dot {
      font-family: var(--font-mono);
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #fbbf24;
    }
    .live-dot i {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #fbbf24;
      box-shadow: 0 0 8px #fbbf24;
      animation: pulse 2s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.85); }
    }
    .groups-stack {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .hud-card {
      background: var(--card-bg);
      border: 1px solid var(--border-orange);
      border-radius: 10px;
      padding: ${isSidebar ? '12px' : '16px'};
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    }
    .group-summary,
    .models-summary {
      list-style: none;
      cursor: pointer;
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
    }
    .group-summary::-webkit-details-marker,
    .models-summary::-webkit-details-marker {
      display: none;
    }
    .group-title-wrap h2 {
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #ffffff;
    }
    .group-desc {
      font-size: 11.5px;
      color: var(--text-muted);
      margin-top: 3px;
    }
    .chevron {
      color: var(--accent);
      font-size: 12px;
      line-height: 1;
      transition: transform 0.2s ease;
      margin-top: 2px;
    }
    details:not([open]) > summary .chevron {
      transform: rotate(-90deg);
    }
    .buckets-stack {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 14px;
    }
    .bucket-card {
      display: flex;
      align-items: center;
      gap: 16px;
      padding: ${isSidebar ? '10px 12px' : '14px 16px'};
      border-radius: 8px;
      background: var(--inner-bg);
      border: 1px solid var(--border-subtle);
    }
    .ring-wrap {
      position: relative;
      width: 66px;
      height: 66px;
      flex-shrink: 0;
    }
    .ring-svg {
      width: 66px;
      height: 66px;
      transform: rotate(-90deg);
    }
    .ring-track {
      fill: none;
      stroke: rgba(255, 255, 255, 0.08);
      stroke-width: 6;
    }
    .ring-progress {
      fill: none;
      stroke-width: 6;
      stroke-linecap: round;
      transition: stroke-dashoffset 0.55s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .ring-center {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
    }
    .ring-pct {
      font-family: var(--font-mono);
      font-size: 14px;
      font-weight: 800;
      color: #ffffff;
      font-variant-numeric: tabular-nums;
    }
    .ring-pct small {
      font-size: 10px;
      font-weight: 600;
      opacity: 0.8;
    }
    .bucket-info {
      flex: 1;
      min-width: 0;
    }
    .bucket-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-bottom: 8px;
    }
    .bucket-title {
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: #ffffff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .bar-track {
      height: 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
      margin-bottom: 8px;
    }
    .bar-fill {
      height: 100%;
      border-radius: 999px;
      transition: width 0.55s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .bucket-meta {
      font-size: 11.5px;
      color: var(--text-muted);
      display: flex;
      gap: 5px;
      flex-wrap: wrap;
    }
    .bucket-meta strong {
      font-family: var(--font-mono);
      color: #ffffff;
    }
    .models-title {
      font-family: var(--font-mono);
      font-size: 11.5px;
      font-weight: 800;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--accent-soft);
    }
    .models-list {
      margin-top: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      border-top: 1px solid var(--border-subtle);
      padding-top: 12px;
    }
    .model-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 12px;
      padding: 9px 12px;
      border-radius: 8px;
      background: var(--inner-bg);
      border: 1px solid var(--border-subtle);
    }
    .model-name {
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .model-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }
    .mini-bar {
      width: 64px;
      height: 5px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
    }
    .mini-bar-fill {
      height: 100%;
      border-radius: 999px;
    }
    .model-pct {
      font-family: var(--font-mono);
      width: 38px;
      text-align: right;
      font-size: 11.5px;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
    }
    .hud-footer {
      font-family: var(--font-mono);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      padding: 2px 2px 0;
    }
    .muted { color: var(--text-muted); }
    .warn-inline { color: #fbbf24; }
    .loading-card, .error-card {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 10px;
      padding: 28px 16px;
    }
    .error-icon {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      background: rgba(251, 113, 133, 0.16);
      color: #fda4af;
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 18px;
    }
    .spinner {
      width: 28px;
      height: 28px;
      border: 3px solid rgba(255, 255, 255, 0.12);
      border-top-color: var(--accent);
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div class="container">
    <div class="header-block">
      <header class="topbar">
        <div class="brand">
          <div class="brand-icon">✦</div>
          <div>
            <h1>${escapeHtml(t.title)}</h1>
            <p>${escapeHtml(t.subtitle)}</p>
          </div>
        </div>
        <button class="lang-btn" onclick="post('toggleLang')" title="Toggle EN / ES">${lang.toUpperCase()}</button>
      </header>
      <div class="actions">
        <button onclick="post('toggleMode')" title="Toggle Remaining / Used">
          ${mode === 'remaining' ? escapeHtml(t.remaining) : escapeHtml(t.used)} %
        </button>
        <button onclick="post('refresh')" title="${escapeHtml(t.refresh)}">↻ ${escapeHtml(t.refresh)}</button>
      </div>
    </div>
    ${bodyContent}
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    function post(type) {
      vscode.postMessage({ type });
    }
    const detailsEl = document.querySelector('details.models-card');
    if (detailsEl) {
      const saved = vscode.getState() || {};
      if (typeof saved.modelsOpen === 'boolean') detailsEl.open = saved.modelsOpen;
      detailsEl.addEventListener('toggle', () => {
        vscode.setState({ ...vscode.getState(), modelsOpen: detailsEl.open });
      });
    }
  </script>
</body>
</html>`;
}
