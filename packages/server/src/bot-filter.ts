/*
 * Bot traffic detection and removal. When enabled, the overview subtracts bot traffic from every figure (totals, series,
 * breakdowns) and reports what was removed. The filter works post-query: it makes a few extra Umami calls filtered to the
 * bot criteria, then subtracts those numbers from the main results.
 *
 * Default criteria: none — each site configures its own language prefixes.
 * Example for a French-only site: `{ languages: ['zh'] }` (catches zh-CN, zh-TW, zh-HK…).
 *
 * Sites can customise or disable the filter. A real French visitor from YouTube, Google or a Google Business Profile
 * is never caught because:
 *  - The language filter targets "zh" prefixes only (French browsers report "fr")
 *  - UTM-tagged traffic (youtube, google) is unaffected by language filtering
 */
import type { BotFilter, Item, Totals } from 'stats-kit/contract';
import type { Texts } from 'stats-kit/contract';
import { settle, type Fetch } from './http.ts';
import { parseStats, type Point, type UmamiClient } from './umami.ts';

/** Configuration of the bot filter. */
export interface BotFilterConfig {
  /**
   * Enable bot filtering (default: `true`). Set to `false` to show raw Umami data.
   * When enabled, the overview makes extra Umami queries to measure bot traffic and subtracts it.
   */
  enabled?: boolean;
  /**
   * Language prefixes considered as bot traffic. Each string is matched against the start of the browser language
   * reported by Umami (case-insensitive). Default: `[]` (no language excluded; each site sets its own criteria).
   */
  languages?: string[];
}

/** Resolved config with defaults applied. */
export interface ResolvedBotFilter {
  enabled: boolean;
  languages: string[];
}

export const DEFAULT_BOT_LANGUAGES: string[] = [];

export function resolveBotFilter(config: BotFilterConfig | undefined | null): ResolvedBotFilter {
  return {
    enabled: config?.enabled !== false,
    languages: config?.languages ?? DEFAULT_BOT_LANGUAGES,
  };
}

/** True when the language code matches one of the bot prefixes (case-insensitive). */
export function isBot(language: string, prefixes: string[]): boolean {
  const lc = language.toLowerCase();
  return prefixes.some((p) => lc.startsWith(p.toLowerCase()));
}

/** Umami `query` parameter that selects sessions whose language equals `lang`. */
const langQuery = (lang: string) => `c.language=${lang}`;

const ZERO: Totals = { pageviews: 0, visitors: 0, visits: 0, bounces: 0, totaltime: 0 };
const addTotals = (a: Totals, b: Totals): Totals => ({
  pageviews: a.pageviews + b.pageviews, visitors: a.visitors + b.visitors, visits: a.visits + b.visits,
  bounces: a.bounces + b.bounces, totaltime: a.totaltime + b.totaltime,
});
const subTotals = (a: Totals, b: Totals): Totals => ({
  pageviews: Math.max(0, a.pageviews - b.pageviews), visitors: Math.max(0, a.visitors - b.visitors),
  visits: Math.max(0, a.visits - b.visits), bounces: Math.max(0, a.bounces - b.bounces),
  totaltime: Math.max(0, a.totaltime - b.totaltime),
});

/**
 * Queries Umami for bot traffic totals by summing stats for each bot language found in the language breakdown.
 * Returns the totals to subtract and the list of bot language codes actually found.
 */
export async function queryBotTotals(
  umami: UmamiClient,
  languages: Item[],
  prefixes: string[],
  startAt: number,
  endAt: number,
): Promise<{ totals: Totals; langs: string[] }> {
  const botLangs = languages.filter((l) => isBot(l.key, prefixes)).map((l) => l.key);
  if (!botLangs.length) return { totals: { ...ZERO }, langs: [] };
  const results = await Promise.all(
    botLangs.map((lang) => settle(umami.get<Record<string, unknown>>('stats', { startAt, endAt, query: langQuery(lang) }), null)),
  );
  let sum: Totals = { ...ZERO };
  for (const r of results) if (r) sum = addTotals(sum, parseStats(r));
  return { totals: sum, langs: botLangs };
}

/** Queries bot page views per slot (for series subtraction). Returns an array aligned on `unit`. */
export async function queryBotSeries(
  umami: UmamiClient,
  botLangs: string[],
  startAt: number,
  endAt: number,
  unit: string,
  timezone: string,
): Promise<{ pageviews: Point[]; sessions: Point[] }> {
  if (!botLangs.length) return { pageviews: [], sessions: [] };
  const results = await Promise.all(
    botLangs.map((lang) =>
      settle(
        umami.get<{ pageviews?: Point[]; sessions?: Point[] }>('pageviews', { startAt, endAt, unit, timezone, query: langQuery(lang) }),
        {} as { pageviews?: Point[]; sessions?: Point[] },
      ),
    ),
  );
  // merge all languages
  const pvMap = new Map<string, number>();
  const sessMap = new Map<string, number>();
  for (const r of results) {
    for (const p of r.pageviews ?? []) pvMap.set(p.x, (pvMap.get(p.x) ?? 0) + p.y);
    for (const p of r.sessions ?? []) sessMap.set(p.x, (sessMap.get(p.x) ?? 0) + p.y);
  }
  return {
    pageviews: [...pvMap].map(([x, y]) => ({ x, y })),
    sessions: [...sessMap].map(([x, y]) => ({ x, y })),
  };
}

/** Queries which pages bots visited (for breakdown subtraction). */
export async function queryBotPages(
  umami: UmamiClient,
  botLangs: string[],
  startAt: number,
  endAt: number,
): Promise<Point[]> {
  if (!botLangs.length) return [];
  const results = await Promise.all(
    botLangs.map((lang) => settle(umami.metric('path', startAt, endAt, 500, { query: langQuery(lang) }), [] as Point[])),
  );
  const map = new Map<string, number>();
  for (const pts of results) for (const p of pts) map.set(p.x, (map.get(p.x) ?? 0) + p.y);
  return [...map].map(([x, y]) => ({ x, y }));
}

/** Removes bot items from a breakdown list (items whose key matches a bot prefix). */
export function filterItems(items: Item[], prefixes: string[]): Item[] {
  return items.filter((i) => !isBot(i.key, prefixes));
}

/** Subtracts bot page views from a page breakdown (by path key). */
export function subtractPageItems(items: Item[], botPages: Map<string, number>): Item[] {
  return items.map((item) => {
    const bot = botPages.get(item.key) ?? 0;
    return bot > 0 ? { ...item, value: Math.max(0, item.value - bot) } : item;
  }).filter((i) => i.value > 0);
}

/** Subtracts bot values from a number array, element by element. */
export function subtractSeries(series: number[], bot: number[]): number[] {
  return series.map((v, i) => Math.max(0, v - (bot[i] ?? 0)));
}

/** Builds the human-readable criteria list for the response. */
export function criteriaTexts(botLangs: string[], texts: Texts): string[] {
  if (!botLangs.length) return [];
  const langList = botLangs.join(', ');
  return [texts.stats.botLanguages.replace('{langs}', langList)];
}

/** Inactive bot filter result. */
export const INACTIVE_FILTER: BotFilter = { active: false, criteria: [], removed: { ...ZERO }, removedPrevious: null };

export { subTotals, addTotals, ZERO as ZERO_TOTALS };
