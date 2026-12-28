import { settle } from "./http.js";
export const DEFAULT_BOT_LANGUAGES = [];
export function resolveBotFilter(config) {
    return {
        enabled: config?.enabled !== false,
        languages: config?.languages ?? DEFAULT_BOT_LANGUAGES,
        countries: (config?.countries ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean),
    };
}
/** True when the language code matches one of the bot prefixes (case-insensitive). */
export function isBot(language, prefixes) {
    const lc = language.toLowerCase();
    return prefixes.some((p) => lc.startsWith(p.toLowerCase()));
}
/** Languages recorded by Umami over the period, in their exact form ("zh-CN", not "zh"). */
async function recordedLanguages(umami, startAt, endAt) {
    const values = await settle(umami.get('values', { type: 'language', startAt, endAt }), null);
    if (Array.isArray(values))
        return values.map((v) => String(v.value ?? '')).filter(Boolean);
    // very old Umami without `values`: the ranking of languages (codes may then be shortened)
    return (await settle(umami.metric('language', startAt, endAt, 100), [])).map((p) => p.x);
}
/** Resolves the filter for a period; `null` when nothing is configured or no bot language was recorded and no country is named. */
export async function resolveBotScope(umami, bf, startAt, endAt) {
    const countries = bf?.countries ?? [];
    if (!bf?.enabled || (!bf.languages.length && !countries.length))
        return null;
    const languages = bf.languages.length ? (await recordedLanguages(umami, startAt, endAt)).filter((l) => isBot(l, bf.languages)) : [];
    if (!languages.length && !countries.length)
        return null;
    const params = {};
    if (languages.length)
        params['language'] = `neq.${languages.join(',')}`;
    if (countries.length)
        params['country'] = `neq.${countries.join(',')}`;
    return { params, languages, countries };
}
/** The same client, every call carrying the given filters (those of the call win). */
export function withFilters(umami, params) {
    return {
        config: umami.config,
        get: (path, p = {}) => umami.get(path, { ...params, ...p }),
        metric: (type, startAt, endAt, limit, extra = {}) => umami.metric(type, startAt, endAt, limit, { ...params, ...extra }),
        reset: () => umami.reset(),
    };
}
const ZERO = { pageviews: 0, visitors: 0, visits: 0, bounces: 0, totaltime: 0 };
const subTotals = (a, b) => ({
    pageviews: Math.max(0, a.pageviews - b.pageviews), visitors: Math.max(0, a.visitors - b.visitors),
    visits: Math.max(0, a.visits - b.visits), bounces: Math.max(0, a.bounces - b.bounces),
    totaltime: Math.max(0, a.totaltime - b.totaltime),
});
/** Human-readable criteria of the response. */
export function criteriaTexts(scope, texts) {
    const out = [];
    if (scope.languages.length)
        out.push(texts.stats.botLanguages.replace('{langs}', scope.languages.join(', ')));
    if (scope.countries.length)
        out.push(texts.stats.botCountries.replace('{countries}', scope.countries.join(', ')));
    return out;
}
export { subTotals, ZERO as ZERO_TOTALS };
