/*
 * Bot traffic detection and removal. When criteria are configured, every Umami call of the overview carries Umami's own
 * "is not" filters (`language=neq.zh-CN,zh-TW`, `country=neq.CN,SG`): totals, comparison, series, heatmap, rankings (pages,
 * countries, devices, sources…), recent visits and active visitors are all computed by Umami WITHOUT the bots, so nothing
 * is left to subtract. What was removed is the difference between the raw and the filtered totals.
 *
 * Default criteria: none — each site configures its own.
 *  - `languages`: browser language prefixes, e.g. `['zh']` (catches zh-CN, zh-TW…); resolved to the exact codes Umami recorded.
 *  - `countries`: ISO country codes, e.g. `['CN', 'SG']`, for sites that have no audience there (automated traffic from
 *    cloud datacentres: one page view, no event, no duration, a single screen size).
 * A visit is removed when it matches ANY criterion. A real visitor from France, Switzerland… is never caught as long as
 * the criteria name neither their language nor their country.
 */
import type { Texts, Totals } from 'stats-kit/contract';
import { settle } from './http.ts';
import type { UmamiClient } from './umami.ts';

/** Configuration of the bot filter. */
export interface BotFilterConfig {
  /**
   * Enable bot filtering (default: `true`). Set to `false` to show raw Umami data.
   * When enabled, every Umami query excludes the bot traffic (and two extra queries measure what was removed).
   */
  enabled?: boolean;
  /**
   * Language prefixes considered as bot traffic. Each string is matched against the start of the browser language
   * reported by Umami (case-insensitive). Default: `[]` (no language excluded; each site sets its own criteria).
   */
  languages?: string[];
  /** ISO 3166 country codes (case-insensitive) whose traffic is considered as bots. Default: `[]`. */
  countries?: string[];
}

/** Resolved config with defaults applied. */
export interface ResolvedBotFilter {
  enabled: boolean;
  languages: string[];
  countries?: string[];
}

export const DEFAULT_BOT_LANGUAGES: string[] = [];

export function resolveBotFilter(config: BotFilterConfig | undefined | null): ResolvedBotFilter {
  return {
    enabled: config?.enabled !== false,
    languages: config?.languages ?? DEFAULT_BOT_LANGUAGES,
    countries: (config?.countries ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean),
  };
}

/** True when the language code matches one of the bot prefixes (case-insensitive). */
export function isBot(language: string, prefixes: string[]): boolean {
  const lc = language.toLowerCase();
  return prefixes.some((p) => lc.startsWith(p.toLowerCase()));
}

/** What the filter excludes for a period: Umami filters to add to every call, and the criteria found in the data. */
export interface BotScope {
  /** Umami query parameters (`language=neq.zh-CN`, `country=neq.CN,SG`) that keep everything but the bots. */
  params: Record<string, string>;
  /** Exact browser languages recorded by Umami that match the configured prefixes. */
  languages: string[];
  countries: string[];
}

/** Languages recorded by Umami over the period, in their exact form ("zh-CN", not "zh"). */
async function recordedLanguages(umami: UmamiClient, startAt: number, endAt: number): Promise<string[]> {
  const values = await settle(umami.get<{ value?: string }[]>('values', { type: 'language', startAt, endAt }), null);
  if (Array.isArray(values)) return values.map((v) => String(v.value ?? '')).filter(Boolean);
  // very old Umami without `values`: the ranking of languages (codes may then be shortened)
  return (await settle(umami.metric('language', startAt, endAt, 100), [])).map((p) => p.x);
}

/** Resolves the filter for a period; `null` when nothing is configured or no bot language was recorded and no country is named. */
export async function resolveBotScope(umami: UmamiClient, bf: ResolvedBotFilter | undefined, startAt: number, endAt: number): Promise<BotScope | null> {
  const countries = bf?.countries ?? [];
  if (!bf?.enabled || (!bf.languages.length && !countries.length)) return null;
  const languages = bf.languages.length ? (await recordedLanguages(umami, startAt, endAt)).filter((l) => isBot(l, bf.languages)) : [];
  if (!languages.length && !countries.length) return null;
  const params: Record<string, string> = {};
  if (languages.length) params['language'] = `neq.${languages.join(',')}`;
  if (countries.length) params['country'] = `neq.${countries.join(',')}`;
  return { params, languages, countries };
}

/** The same client, every call carrying the given filters (those of the call win). */
export function withFilters(umami: UmamiClient, params: Record<string, string>): UmamiClient {
  return {
    config: umami.config,
    get: (path, p = {}) => umami.get(path, { ...params, ...p }),
    metric: (type, startAt, endAt, limit, extra = {}) => umami.metric(type, startAt, endAt, limit, { ...params, ...extra }),
    reset: () => umami.reset(),
  };
}

const ZERO: Totals = { pageviews: 0, visitors: 0, visits: 0, bounces: 0, totaltime: 0 };
const subTotals = (a: Totals, b: Totals): Totals => ({
  pageviews: Math.max(0, a.pageviews - b.pageviews), visitors: Math.max(0, a.visitors - b.visitors),
  visits: Math.max(0, a.visits - b.visits), bounces: Math.max(0, a.bounces - b.bounces),
  totaltime: Math.max(0, a.totaltime - b.totaltime),
});

/** Human-readable criteria of the response. */
export function criteriaTexts(scope: Pick<BotScope, 'languages' | 'countries'>, texts: Texts): string[] {
  const out: string[] = [];
  if (scope.languages.length) out.push(texts.stats.botLanguages.replace('{langs}', scope.languages.join(', ')));
  if (scope.countries.length) out.push(texts.stats.botCountries.replace('{countries}', scope.countries.join(', ')));
  return out;
}

export { subTotals, ZERO as ZERO_TOTALS };
