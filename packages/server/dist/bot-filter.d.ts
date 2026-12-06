import type { BotFilter, Item, Totals } from 'stats-kit/contract';
import type { Texts } from 'stats-kit/contract';
import { type Point, type UmamiClient } from './umami.ts';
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
export declare const DEFAULT_BOT_LANGUAGES: string[];
export declare function resolveBotFilter(config: BotFilterConfig | undefined | null): ResolvedBotFilter;
/** True when the language code matches one of the bot prefixes (case-insensitive). */
export declare function isBot(language: string, prefixes: string[]): boolean;
declare const ZERO: Totals;
declare const addTotals: (a: Totals, b: Totals) => Totals;
declare const subTotals: (a: Totals, b: Totals) => Totals;
/**
 * Queries Umami for bot traffic totals by summing stats for each bot language found in the language breakdown.
 * Returns the totals to subtract and the list of bot language codes actually found.
 */
export declare function queryBotTotals(umami: UmamiClient, languages: Item[], prefixes: string[], startAt: number, endAt: number): Promise<{
    totals: Totals;
    langs: string[];
}>;
/** Queries bot page views per slot (for series subtraction). Returns an array aligned on `unit`. */
export declare function queryBotSeries(umami: UmamiClient, botLangs: string[], startAt: number, endAt: number, unit: string, timezone: string): Promise<{
    pageviews: Point[];
    sessions: Point[];
}>;
/** Queries which pages bots visited (for breakdown subtraction). */
export declare function queryBotPages(umami: UmamiClient, botLangs: string[], startAt: number, endAt: number): Promise<Point[]>;
/** Removes bot items from a breakdown list (items whose key matches a bot prefix). */
export declare function filterItems(items: Item[], prefixes: string[]): Item[];
/** Subtracts bot page views from a page breakdown (by path key). */
export declare function subtractPageItems(items: Item[], botPages: Map<string, number>): Item[];
/** Subtracts bot values from a number array, element by element. */
export declare function subtractSeries(series: number[], bot: number[]): number[];
/** Builds the human-readable criteria list for the response. */
export declare function criteriaTexts(botLangs: string[], texts: Texts): string[];
/** Inactive bot filter result. */
export declare const INACTIVE_FILTER: BotFilter;
export { subTotals, addTotals, ZERO as ZERO_TOTALS };
