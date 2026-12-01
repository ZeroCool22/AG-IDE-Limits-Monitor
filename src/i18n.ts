import * as vscode from 'vscode';

export type Lang = 'en' | 'es';
export type DisplayMode = 'remaining' | 'used';

export interface Translations {
  title: string;
  subtitle: string;
  refresh: string;
  remaining: string;
  used: string;
  fiveHour: string;
  weekly: string;
  fiveHourShort: string;
  weeklyShort: string;
  resetsIn: string;
  resetsAt: string;
  updatedJustNow: string;
  updatedAgo: string;
  plan: string;
  credits: string;
  promptCredits: string;
  flowCredits: string;
  modelsBreakdown: string;
  loading: string;
  errorTitle: string;
  retry: string;
  clickToOpen: string;
  lowQuotaWarning: string;
  liveSync: string;
}

const EN: Translations = {
  title: 'Antigravity Limits',
  subtitle: 'Real-time model quota HUD',
  refresh: 'Refresh',
  remaining: 'Remaining',
  used: 'Used',
  fiveHour: '5-Hour Limit',
  weekly: 'Weekly Limit',
  fiveHourShort: '5h',
  weeklyShort: 'Wk',
  resetsIn: 'Resets in',
  resetsAt: 'Resets',
  updatedJustNow: 'Updated just now',
  updatedAgo: 'Updated {s}s ago',
  plan: 'Plan',
  credits: 'AI Credits',
  promptCredits: 'Prompt',
  flowCredits: 'Flow',
  modelsBreakdown: 'Per-Model Quota',
  loading: 'Connecting to Antigravity Hub...',
  errorTitle: 'Could not read Antigravity quota',
  retry: 'Retry',
  clickToOpen: 'Click to open Limits Dashboard',
  lowQuotaWarning: 'Antigravity quota low: {group} ({window}) is at {pct}% remaining.',
  liveSync: 'Live',
};

const ES: Translations = {
  title: 'Límites Antigravity',
  subtitle: 'Monitor de cuota en tiempo real',
  refresh: 'Actualizar',
  remaining: 'Disponible',
  used: 'Usado',
  fiveHour: 'Límite 5 Horas',
  weekly: 'Límite Semanal',
  fiveHourShort: '5h',
  weeklyShort: 'Sem',
  resetsIn: 'Se reinicia en',
  resetsAt: 'Reinicia',
  updatedJustNow: 'Actualizado recién',
  updatedAgo: 'Hace {s}s',
  plan: 'Plan',
  credits: 'Créditos IA',
  promptCredits: 'Prompt',
  flowCredits: 'Flow',
  modelsBreakdown: 'Cuota por Modelo',
  loading: 'Conectando con Antigravity Hub...',
  errorTitle: 'No se pudo leer la cuota de Antigravity',
  retry: 'Reintentar',
  clickToOpen: 'Clic para abrir el Dashboard de Límites',
  lowQuotaWarning: 'Cuota baja en Antigravity: {group} ({window}) tiene {pct}% disponible.',
  liveSync: 'En vivo',
};

export function resolveLang(setting?: string): Lang {
  if (setting === 'en' || setting === 'es') return setting;
  const ideLang = (vscode.env.language || 'en').toLowerCase();
  return ideLang.startsWith('es') ? 'es' : 'en';
}

export function getTranslations(lang: Lang): Translations {
  return lang === 'es' ? ES : EN;
}

export function formatPct(remainingFraction: number, mode: DisplayMode): number {
  const clamped = Math.max(0, Math.min(1, remainingFraction));
  const val = mode === 'remaining' ? clamped * 100 : (1 - clamped) * 100;
  return Math.round(val);
}

export function formatCountdown(resetIso: string | undefined, lang: Lang): string {
  if (!resetIso) return '—';
  const target = Date.parse(resetIso);
  if (Number.isNaN(target)) return '—';
  const diffMs = target - Date.now();
  if (diffMs <= 0) return lang === 'es' ? 'Ahora' : 'Now';

  const totalMin = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;

  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return mins > 0 ? `${mins}m` : '<1m';
}

export function formatLocalTime(resetIso: string | undefined, lang: Lang): string {
  if (!resetIso) return '';
  const d = new Date(resetIso);
  if (Number.isNaN(d.getTime())) return '';
  const locale = lang === 'es' ? 'es-AR' : 'en-US';
  const sameDay = d.toDateString() === new Date().toDateString();
  if (sameDay) {
    return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
