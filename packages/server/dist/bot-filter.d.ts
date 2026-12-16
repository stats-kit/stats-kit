import type { Texts, Totals } from 'stats-kit/contract';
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
export declare const DEFAULT_BOT_LANGUAGES: string[];
export declare function resolveBotFilter(config: BotFilterConfig | undefined | null): ResolvedBotFilter;
/** True when the language code matches one of the bot prefixes (case-insensitive). */
export declare function isBot(language: string, prefixes: string[]): boolean;
/** What the filter excludes for a period: Umami filters to add to every call, and the criteria found in the data. */
export interface BotScope {
    /** Umami query parameters (`language=neq.zh-CN`, `country=neq.CN,SG`) that keep everything but the bots. */
    params: Record<string, string>;
    /** Exact browser languages recorded by Umami that match the configured prefixes. */
    languages: string[];
    countries: string[];
}
/** Resolves the filter for a period; `null` when nothing is configured or no bot language was recorded and no country is named. */
export declare function resolveBotScope(umami: UmamiClient, bf: ResolvedBotFilter | undefined, startAt: number, endAt: number): Promise<BotScope | null>;
/** The same client, every call carrying the given filters (those of the call win). */
export declare function withFilters(umami: UmamiClient, params: Record<string, string>): UmamiClient;
declare const ZERO: Totals;
declare const subTotals: (a: Totals, b: Totals) => Totals;
/** Human-readable criteria of the response. */
export declare function criteriaTexts(scope: Pick<BotScope, 'languages' | 'countries'>, texts: Texts): string[];
export { subTotals, ZERO as ZERO_TOTALS };
