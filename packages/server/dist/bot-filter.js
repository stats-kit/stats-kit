import { settle } from "./http.js";
import { parseStats } from "./umami.js";
export const DEFAULT_BOT_LANGUAGES = [];
export function resolveBotFilter(config) {
    return {
        enabled: config?.enabled !== false,
        languages: config?.languages ?? DEFAULT_BOT_LANGUAGES,
    };
}
/** True when the language code matches one of the bot prefixes (case-insensitive). */
export function isBot(language, prefixes) {
    const lc = language.toLowerCase();
    return prefixes.some((p) => lc.startsWith(p.toLowerCase()));
}
/** Umami `query` parameter that selects sessions whose language equals `lang`. */
const langQuery = (lang) => `c.language=${lang}`;
const ZERO = { pageviews: 0, visitors: 0, visits: 0, bounces: 0, totaltime: 0 };
const addTotals = (a, b) => ({
    pageviews: a.pageviews + b.pageviews, visitors: a.visitors + b.visitors, visits: a.visits + b.visits,
    bounces: a.bounces + b.bounces, totaltime: a.totaltime + b.totaltime,
});
const subTotals = (a, b) => ({
    pageviews: Math.max(0, a.pageviews - b.pageviews), visitors: Math.max(0, a.visitors - b.visitors),
    visits: Math.max(0, a.visits - b.visits), bounces: Math.max(0, a.bounces - b.bounces),
    totaltime: Math.max(0, a.totaltime - b.totaltime),
});
/**
 * Queries Umami for bot traffic totals by summing stats for each bot language found in the language breakdown.
 * Returns the totals to subtract and the list of bot language codes actually found.
 */
export async function queryBotTotals(umami, languages, prefixes, startAt, endAt) {
    const botLangs = languages.filter((l) => isBot(l.key, prefixes)).map((l) => l.key);
    if (!botLangs.length)
        return { totals: { ...ZERO }, langs: [] };
    const results = await Promise.all(botLangs.map((lang) => settle(umami.get('stats', { startAt, endAt, query: langQuery(lang) }), null)));
    let sum = { ...ZERO };
    for (const r of results)
        if (r)
            sum = addTotals(sum, parseStats(r));
    return { totals: sum, langs: botLangs };
}
/** Queries bot page views per slot (for series subtraction). Returns an array aligned on `unit`. */
export async function queryBotSeries(umami, botLangs, startAt, endAt, unit, timezone) {
    if (!botLangs.length)
        return { pageviews: [], sessions: [] };
    const results = await Promise.all(botLangs.map((lang) => settle(umami.get('pageviews', { startAt, endAt, unit, timezone, query: langQuery(lang) }), {})));
    // merge all languages
    const pvMap = new Map();
    const sessMap = new Map();
    for (const r of results) {
        for (const p of r.pageviews ?? [])
            pvMap.set(p.x, (pvMap.get(p.x) ?? 0) + p.y);
        for (const p of r.sessions ?? [])
            sessMap.set(p.x, (sessMap.get(p.x) ?? 0) + p.y);
    }
    return {
        pageviews: [...pvMap].map(([x, y]) => ({ x, y })),
        sessions: [...sessMap].map(([x, y]) => ({ x, y })),
    };
}
/** Queries which pages bots visited (for breakdown subtraction). */
export async function queryBotPages(umami, botLangs, startAt, endAt) {
    if (!botLangs.length)
        return [];
    const results = await Promise.all(botLangs.map((lang) => settle(umami.metric('path', startAt, endAt, 500, { query: langQuery(lang) }), [])));
    const map = new Map();
    for (const pts of results)
        for (const p of pts)
            map.set(p.x, (map.get(p.x) ?? 0) + p.y);
    return [...map].map(([x, y]) => ({ x, y }));
}
/** Removes bot items from a breakdown list (items whose key matches a bot prefix). */
export function filterItems(items, prefixes) {
    return items.filter((i) => !isBot(i.key, prefixes));
}
/** Subtracts bot page views from a page breakdown (by path key). */
export function subtractPageItems(items, botPages) {
    return items.map((item) => {
        const bot = botPages.get(item.key) ?? 0;
        return bot > 0 ? { ...item, value: Math.max(0, item.value - bot) } : item;
    }).filter((i) => i.value > 0);
}
/** Subtracts bot values from a number array, element by element. */
export function subtractSeries(series, bot) {
    return series.map((v, i) => Math.max(0, v - (bot[i] ?? 0)));
}
/** Builds the human-readable criteria list for the response. */
export function criteriaTexts(botLangs, texts) {
    if (!botLangs.length)
        return [];
    const langList = botLangs.join(', ');
    return [texts.stats.botLanguages.replace('{langs}', langList)];
}
/** Inactive bot filter result. */
export const INACTIVE_FILTER = { active: false, criteria: [], removed: { ...ZERO }, removedPrevious: null };
export { subTotals, addTotals, ZERO as ZERO_TOTALS };
