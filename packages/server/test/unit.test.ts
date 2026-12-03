import { describe, expect, it, vi } from 'vitest';
import {
  Cache, SourceError, TokenHolder, alignSeries, encodePng, groupPaths, heatmap, isoSeconds, logicalPath, pageRows, parseCredentials, parseStats, palette,
  reportDue, resolveRange, searchPeriod, signJwt, slotOf, slotOfLabel, slotsBetween, startWeeklyReport, toItems, weekId, weeklyTick, zonedToInstant,
  gscFromEnv, umamiFromEnv, youtubeFromEnv, sourcesFromEnv, umamiConfigured, gscConfigured, youtubeConfigured,
  resolveBotFilter, isBot, queryBotTotals, queryBotSeries, queryBotPages,
} from 'stats-kit/server';
import type { UmamiClient } from 'stats-kit/server';
import { errorMessage, json, qs, settle } from '../src/http.ts';
import { labelOf, pageGroups, emptyOverview } from '../src/overview.ts';
import { filterItems, subtractPageItems, subtractSeries, criteriaTexts } from '../src/bot-filter.ts';
import { tableRows, siteSide } from '../src/youtube.ts';
import { offsetAt, ymd } from '../src/time.ts';
import { rgb } from '../src/report/theme.ts';
import { esc, escLines } from '../src/report/mail-kit.ts';
import { generateKeyPairSync, createVerify } from 'node:crypto';

const NOW = Date.parse('2026-11-16T10:30:00Z'); // Monday

describe('time', () => {
  it('wall-clock time and instants, daylight saving time included', () => {
    expect(slotOf(NOW, 'hour', 'Europe/Paris')).toBe('2026-11-16T11');
    expect(slotOf(NOW, 'day', 'America/New_York')).toBe('2026-11-16');
    expect(new Date(zonedToInstant(2026, 7, 1, 0, 'Europe/Paris')).toISOString()).toBe('2026-06-30T22:00:00.000Z');
    expect(new Date(zonedToInstant(2026, 1, 1, 0, 'Europe/Paris')).toISOString()).toBe('2025-12-31T23:00:00.000Z');
    expect(offsetAt(NOW, 'UTC')).toBe(0);
    expect(ymd(NOW)).toBe('2026-11-16');
  });
  it('continuous slots, including on a clock change', () => {
    expect(slotsBetween(NOW - 3 * 3_600_000, NOW, 'hour', 'UTC')).toEqual(['2026-11-16T07', '2026-11-16T08', '2026-11-16T09', '2026-11-16T10']);
    expect(slotsBetween(Date.parse('2026-10-24T22:00:00Z'), Date.parse('2026-10-26T23:00:00Z'), 'day', 'Europe/Paris')).toEqual(['2026-10-25', '2026-10-26']);
    expect(slotsBetween(Date.parse('2026-10-24T22:00:00Z'), Date.parse('2026-10-25T23:00:00Z'), 'hour', 'Europe/Paris')).toHaveLength(24); // 25 real hours, the repeated hour (2 am) forms a single slot
  });
  it('reads source dates (instants or wall-clock times)', () => {
    expect(slotOfLabel('2026-11-16 09:00:00', 'hour', 'Europe/Paris')).toBe('2026-11-16T09');
    expect(slotOfLabel('2026-11-16T08:00:00Z', 'hour', 'Europe/Paris')).toBe('2026-11-16T09');
    expect(slotOfLabel('2026-11-15T23:30:00+00:00', 'day', 'Europe/Paris')).toBe('2026-11-16');
    expect(slotOfLabel('2026-11-16', 'hour', 'UTC')).toBe('2026-11-16T00');
    expect(slotOfLabel('whatever+01:00', 'day', 'UTC')).toBe('whatever+0');
  });
  it('periods: days, 24 hours, chosen dates, refusals', () => {
    const r = resolveRange({ days: '7' }, 'UTC', NOW);
    expect([r.days, r.unit, r.to, r.previousTo === r.from]).toEqual([7, 'day', new Date(NOW).toISOString(), true]);
    expect(resolveRange({ days: 1 }, 'UTC', NOW).unit).toBe('hour');
    expect(resolveRange({ days: 'x' }, 'UTC', NOW).days).toBe(30);
    expect(resolveRange({}, 'UTC', NOW, 14).days).toBe(14);
    expect(resolveRange({ days: 9999 }, 'UTC', NOW).days).toBe(366);
    const c = resolveRange({ from: '2026-11-01', to: '2026-11-07' }, 'Europe/Paris', NOW);
    expect([c.from, c.to, c.days, c.previousFrom]).toEqual(['2026-10-31T23:00:00.000Z', '2026-11-07T23:00:00.000Z', 7, '2026-10-24T23:00:00.000Z']);
    expect(resolveRange({ from: '2026-11-15' }, 'UTC', NOW).to).toBe(new Date(NOW).toISOString());
    expect(resolveRange({ from: '2026-11-20', to: '2026-11-25' }, 'UTC', NOW).days).toBe(30); // in the future: refused
    expect(resolveRange({ from: '2020-01-01', to: '2026-11-01' }, 'UTC', NOW).days).toBe(30); // more than a year: refused
  });
  it('ISO weeks', () => {
    expect(weekId(NOW, 'Europe/Paris')).toBe('2026-W47');
    expect(weekId(Date.parse('2027-01-01T12:00:00Z'), 'UTC')).toBe('2026-W53');
  });
});

describe('HTTP tools', () => {
  it('cache: time to live, shared loading, cap', async () => {
    let t = 0;
    const c = new Cache(() => t);
    const load = vi.fn(async () => t);
    const [a, b] = await Promise.all([c.get('k', 10, load), c.get('k', 10, load)]);
    expect([a, b, load.mock.calls.length]).toEqual([0, 0, 1]);
    t = 20;
    expect(await c.get('k', 10, load)).toBe(20);
    for (let i = 0; i < 205; i++) await c.get(`x${i}`, 10, async () => i);
    c.clear();
    expect(await c.get('k', 10, async () => 'fresh')).toBe('fresh');
    await expect(c.get('err', 10, async () => { throw new Error('no'); })).rejects.toThrow('no');
    expect(new Cache().constructor).toBe(Cache);
  });
  it('cache: an answer in error is not kept, it is read again at the next call', async () => {
    let t = 0;
    const c = new Cache(() => t);
    let fail = true;
    const load = vi.fn(async () => ({ status: fail ? 'error' : 'ok', n: load.mock.calls.length }));
    const keep = (v: { status: string }) => v.status !== 'error';
    expect(await c.get('k', 100, load, keep)).toEqual({ status: 'error', n: 1 });
    expect(await c.get('k', 100, load, keep)).toEqual({ status: 'error', n: 2 }); // read again, not served from the cache
    fail = false;
    expect(await c.get('k', 100, load, keep)).toEqual({ status: 'ok', n: 3 });
    expect(await c.get('k', 100, load, keep)).toEqual({ status: 'ok', n: 3 }); // a good answer is kept
    t = 200;
    fail = true;
    expect(await c.get('k', 100, load, keep)).toEqual({ status: 'error', n: 4 }); // expired good answer replaced by the error, not kept
    fail = false;
    expect(await c.get('k', 100, load, keep)).toEqual({ status: 'ok', n: 5 });
    // a failed load (exception) is not kept either
    let boom = true;
    const thrower = vi.fn(async () => { if (boom) throw new Error('down'); return 'up'; });
    await expect(c.get('e', 100, thrower)).rejects.toThrow('down');
    boom = false;
    expect(await c.get('e', 100, thrower)).toBe('up');
    expect(thrower).toHaveBeenCalledTimes(2);
  });
  it('token: kept, renewed before expiry, forgotten', async () => {
    let t = 0;
    const f = vi.fn(async () => ({ value: `j${f.mock.calls.length}`, expiresInMs: 120_000 }));
    const h = new TokenHolder(f, () => t);
    expect(await Promise.all([h.get(), h.get()])).toEqual(['j1', 'j1']);
    t = 30_000;
    expect(await h.get()).toBe('j1');
    t = 70_000;
    expect(await h.get()).toBe('j2');
    h.reset();
    expect(await h.get()).toBe('j3');
    expect(await new TokenHolder(async () => ({ value: 'v', expiresInMs: 1e9 })).get()).toBe('v');
  });
  it('JSON responses, errors, parameters', async () => {
    expect(await json(new Response('{"a":1}'), 'x')).toEqual({ a: 1 });
    await expect(json(new Response('refused', { status: 403 }), 'gsc', (s) => ` (${s})`)).rejects.toThrow('gsc 403 (403) refused');
    await expect(json(new Response('', { status: 500 }), 'x')).rejects.toMatchObject({ status: 500, message: 'x 500' });
    expect(new SourceError('m').status).toBeNull();
    await expect(json({ ok: false, status: 502, text: () => Promise.reject(new Error('stream')) } as unknown as Response, 'x')).rejects.toThrow('x 502');
    expect(errorMessage('text')).toBe('text');
    expect(errorMessage(new Error('e'))).toBe('e');
    expect(qs({ a: 1, b: undefined, c: 'x y' })).toBe('a=1&c=x+y');
    expect(await settle(Promise.reject(new Error()), 'fallback')).toBe('fallback');
  });
});

describe('aggregations', () => {
  it('logical paths, exclusions, languages', () => {
    expect(logicalPath('/fr/contact/?x=1', { languages: ['fr', 'en'] })).toEqual({ page: '/contact', lang: 'fr' });
    expect(logicalPath('/en', { languages: ['fr', 'en'] })).toEqual({ page: '/', lang: 'en' });
    expect(logicalPath('/de/x', { languages: ['fr'] })).toBeNull();
    expect(logicalPath('/admin/stats')).toBeNull();
    expect(logicalPath('/private', { exclude: /^\/private/ })).toBeNull();
    expect(logicalPath('')).toEqual({ page: '/', lang: null });
    expect(logicalPath('/a/b/')).toEqual({ page: '/a/b', lang: null });
  });
  it('labels, rankings, groups', () => {
    expect(labelOf(undefined, 'x')).toBeNull();
    expect(labelOf({ x: 'X' }, 'x')).toBe('X');
    expect(labelOf({}, 'y')).toBeNull();
    expect(labelOf((k) => (k === 'x' ? 'Ix' : undefined), 'x')).toBe('Ix');
    expect(labelOf(() => undefined, 'x')).toBeNull();
    expect(toItems([{ x: 'b', y: 1 }, { x: 'a', y: 1 }, { x: 'c', y: 5 }, { x: 'c', y: 1 }], [{ x: 'c', y: 2 }])).toEqual([
      { key: 'c', label: null, value: 6, previous: 2 }, { key: 'a', label: null, value: 1, previous: 0 }, { key: 'b', label: null, value: 1, previous: 0 }]);
    expect(toItems([{ x: undefined as unknown as string, y: 3 }])[0]).toEqual({ key: '', label: null, value: 3, previous: null });
    const g = groupPaths([{ x: '/fr/p/a', y: 2 }, { x: '/en/p/a', y: 1 }, { x: '/api/x', y: 9 }, { x: undefined as unknown as string, y: 1 }], { languages: ['fr', 'en'] });
    expect([...g.pages]).toEqual([['/p/a', 3]]);
    expect([...g.langs]).toEqual([['fr', 2], ['en', 1]]);
    expect(groupPaths([{ x: '/a', y: 1 }]).langs.size).toBe(0);
    const groups = pageGroups(new Map([['/p/a', 3], ['/p/b', 1], ['/other', 4]]), new Map([['/p/a', 1]]), [{ id: 'p', title: 'Products', pattern: /^\/p\/([a-z]+)$/, labels: { a: 'Product A' } }, { id: 'all', title: 'All', pattern: /^\/other$/ }]);
    expect(groups[0].items).toEqual([{ key: 'a', label: 'Product A', value: 3, previous: 1 }, { key: 'b', label: null, value: 1, previous: 0 }]);
    expect(groups[1].items[0]).toMatchObject({ key: '/other', value: 4 });
    expect(pageGroups(new Map([['/p/a', 1]]), null, [{ id: 'p', title: 'P', pattern: /^\/p\/(.+)$/ }])[0].items[0].previous).toBeNull();
    expect(pageGroups(new Map(), null)).toEqual([]);
  });
  it('page detail', () => {
    const e = (name: string, pageviews: number | string) => ({ name, pageviews, visitors: 2, visits: 3, bounces: 1, totaltime: 30 });
    const rows = pageRows([e('/fr/a', '10'), e('/en/a', 5), e('/admin', 4), e('/fr/b', 'x')], [e('/fr/a', 0), e('/api', 0)], [e('/fr/a', 0), e('/x/y', 0)], [{ x: '/fr/a', y: 7 }, { x: '/fr/zz', y: 1 }, { x: '/api', y: 1 }], { languages: ['fr', 'en'], labels: { '/a': 'A' } });
    expect(rows[0]).toEqual({ key: '/a', label: 'A', views: 15, visitors: 4, entries: 3, exits: 3, bounces: 1, totaltime: 60, previousViews: 7 });
    expect(rows[1]).toMatchObject({ key: '/b', views: 0 });
  });
  it('aligned series and heatmap', () => {
    expect(alignSeries(['2026-11-15', '2026-11-16'], [{ x: '2026-11-16 00:00:00', y: 4 }, { x: '2026-11-16 00:00:00', y: 1 }], 'day', 'UTC')).toEqual([0, 5]);
    expect(alignSeries(['a'], undefined, 'day', 'UTC')).toEqual([0]);
    const h = heatmap([{ x: '2026-11-16 09:00:00', y: 3 }, { x: '2026-11-22 23:00:00', y: 2 }, { x: 'bad', y: 9 }], 'UTC');
    expect([h[0][9], h[6][23], h.flat().reduce((a, b) => a + b, 0)]).toEqual([3, 2, 5]);
    expect(heatmap(undefined, 'UTC').flat().every((v) => v === 0)).toBe(true);
  });
  it('empty overview of the same shape', () => {
    const o = emptyOverview(resolveRange({ days: 7 }, 'UTC', NOW), 'error', 'outage', NOW);
    expect([o.status, o.error, o.series.slots.length, o.last24h.slots.length, o.heatmap.length]).toEqual(['error', 'outage', 8, 25, 7]);
    expect(emptyOverview(resolveRange({ days: 7 }, 'UTC', NOW), 'not-configured', null).generatedAt).toBeTypeOf('string');
  });
  it('Umami totals of every version', () => {
    expect(parseStats({ pageviews: { value: 5, prev: 3 }, visitors: 2, visits: 'x' })).toEqual({ pageviews: 5, visitors: 2, visits: 0, bounces: 0, totaltime: 0 });
    expect(parseStats(null).pageviews).toBe(0);
    expect(parseStats({ pageviews: { value: 'x' } }).pageviews).toBe(0);
  });
});

describe('settings', () => {
  it('reads environment variables', () => {
    expect(umamiFromEnv({})).toBeNull();
    expect(umamiFromEnv({ UMAMI_API_URL: 'u', UMAMI_WEBSITE_ID: 'w', UMAMI_USERNAME: 'n' })).toBeNull();
    expect(umamiFromEnv({ UMAMI_API_URL: 'u', UMAMI_WEBSITE_ID: 'w', UMAMI_API_KEY: 'k', UMAMI_DASHBOARD_URL: 'false' })).toMatchObject({ apiKey: 'k', dashboardUrl: false });
    expect(umamiFromEnv({ UMAMI_API_URL: 'u', UMAMI_WEBSITE_ID: 'w', UMAMI_USERNAME: 'n', UMAMI_PASSWORD: 'p', UMAMI_DASHBOARD_URL: 'https://d' })).toMatchObject({ dashboardUrl: 'https://d' });
    expect(umamiFromEnv({ UMAMI_API_URL: ' u ', UMAMI_WEBSITE_ID: 'w', UMAMI_USERNAME: 'n', UMAMI_PASSWORD: 'p' })).not.toHaveProperty('dashboardUrl');
    expect(gscFromEnv({ GSC_SITE: 's' })).toBeNull();
    expect(gscFromEnv({ GSC_SITE: 's', GSC_OAUTH: '{}' })).toMatchObject({ property: 's', oauth: '{}' });
    expect(youtubeFromEnv({ YOUTUBE_CLIENT_ID: 'a', YOUTUBE_CLIENT_SECRET: 'b' })).toBeNull();
    expect(youtubeFromEnv({ YOUTUBE_CLIENT_ID: 'a', YOUTUBE_CLIENT_SECRET: 'b', YOUTUBE_REFRESH_TOKEN: 'c' })).toMatchObject({ clientId: 'a' });
    expect(sourcesFromEnv({})).toEqual({ umami: null, gsc: null, youtube: null });
    expect(Object.keys(sourcesFromEnv())).toEqual(['umami', 'gsc', 'youtube']);
    expect(umamiFromEnv()).toBeNull();
    expect(gscFromEnv()).toBeNull();
    expect(youtubeFromEnv()).toBeNull();
  });
  it('knows whether a source is configured', () => {
    expect(umamiConfigured(null)).toBe(false);
    expect(umamiConfigured({ url: 'u', websiteId: 'w', apiKey: 'k' })).toBe(true);
    expect(gscConfigured({ property: 'p' })).toBe(false);
    expect(youtubeConfigured({ clientId: 'a', clientSecret: 'b', refreshToken: '' })).toBe(false);
  });
  it('Google credentials as JSON, base64 or object', () => {
    const o = { client_id: 'i', client_secret: 's', refresh_token: 'r' };
    expect(parseCredentials<{ client_id: string; client_secret: string; refresh_token: string }>(JSON.stringify(o), ['client_id', 'client_secret', 'refresh_token'])).toEqual(o);
    expect(parseCredentials<{ client_id: string; client_secret: string; refresh_token: string }>(Buffer.from(JSON.stringify(o)).toString('base64'), ['client_id'])).toEqual(o);
    expect(parseCredentials<{ client_id: string; client_secret: string; refresh_token: string }>(o, ['client_id'])).toEqual(o);
    expect(parseCredentials<{ client_id: string; client_secret: string; refresh_token: string }>('{"client_id":""}', ['client_id'])).toBeNull();
    expect(parseCredentials<{ client_id: string; client_secret: string; refresh_token: string }>('not json', ['client_id'])).toBeNull();
    expect(parseCredentials<{ client_id: string; client_secret: string; refresh_token: string }>(undefined, ['client_id'])).toBeNull();
  });
  it('signs a verifiable JWT', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwt = signJwt({ client_email: 'c@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }, 'scope', NOW);
    const [h, c, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toMatchObject({ iss: 'c@example.test', scope: 'scope', aud: 'https://oauth2.googleapis.com/token', exp: NOW / 1000 + 3600 });
    expect(createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(s, 'base64url'))).toBe(true);
    expect(signJwt({ client_email: 'c', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), token_uri: 'https://t' }).split('.')).toHaveLength(3);
  });
  it('Search Console period', () => {
    expect(searchPeriod({ days: 7 }, NOW)).toEqual({ days: 7, start: '2026-11-08', end: '2026-11-14', previousStart: '2026-11-01', previousEnd: '2026-11-07' });
    expect(searchPeriod({}, NOW).days).toBe(28);
    expect(searchPeriod({ days: 5000 }, NOW).days).toBe(480);
    expect(searchPeriod({ from: '2026-11-01', to: '2026-11-30' }, NOW)).toMatchObject({ days: 14, end: '2026-11-14', previousEnd: '2026-10-31' });
    expect(searchPeriod({ from: '2026-11-10', to: '2026-11-01' }, NOW).days).toBe(28);
  });
  it('YouTube: durations and tables', () => {
    expect(isoSeconds('PT1M20S')).toBe(80);
    expect(isoSeconds('P1DT1H')).toBe(90000);
    expect(isoSeconds('P0D')).toBe(0);
    expect(isoSeconds('x')).toBe(0);
    expect(isoSeconds(undefined)).toBe(0);
    expect(tableRows({ columnHeaders: [{ name: 'a' }, { name: 'b' }], rows: [[1, 'x']] })).toEqual([{ a: 1, b: 'x' }]);
    expect(tableRows({})).toEqual([]);
  });
  it('YouTube: what the site counts, errors tolerated', async () => {
    expect(await siteSide(undefined, 'youtube', 7, NOW)).toBeNull();
    expect(await siteSide({ visits: async () => { throw new Error('umami'); } }, 'youtube', 7, NOW)).toMatchObject({ visits: null, previousVisits: null });
    expect(await siteSide({ requests: async () => { throw new Error('database'); } }, 'youtube', 7, NOW)).toMatchObject({ visits: null, requests: null, landing: [] });
    expect(await siteSide({ visits: async () => ({ visits: 3, visitors: 2, referred: null, landing: [] }) }, 'youtube', 7, NOW)).toMatchObject({ visits: 3, previousVisits: 3, requests: null });
  });
});

describe('report: building blocks', () => {
  it('complete theme from one colour', () => {
    const p = palette({ brand: '#336699' });
    expect([p.head, p.accentDeep, p.logo]).toEqual(['#336699', '#336699', null]);
    expect(palette({ brand: 'red' }).brand).toBe('#2f5bd3');
    expect(palette({ brand: '#000000', head: '#111111', ink: '#222222', logo: { url: 'u' } })).toMatchObject({ head: '#111111', ink: '#222222', logo: { url: 'u' } });
    expect(rgb('#ff8000')).toEqual([255, 128, 0]);
    expect(esc('<a href="x">\'&')).toBe('&#60;a href=&#34;x&#34;&#62;&#39;&#38;');
    expect(esc(null)).toBe('');
    expect(escLines('a\nb')).toBe('a<br>b');
  });
  it('valid PNG', () => {
    const png = encodePng(new Uint8Array([255, 0, 0, 0, 255, 0]), 2, 1);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.readUInt32BE(16)).toBe(2);
  });
});

describe('scheduling', () => {
  const s = { weekday: 1, hour: 8, timeZone: 'Europe/Paris' };
  it('knows when to send', () => {
    expect(reportDue(Date.parse('2026-11-16T06:00:00Z'), null, s)).toBeNull(); // Monday 7 am
    expect(reportDue(Date.parse('2026-11-16T07:30:00Z'), null, s)).toBe('2026-W47');
    expect(reportDue(Date.parse('2026-11-16T07:30:00Z'), '2026-W47', s)).toBeNull();
    expect(reportDue(Date.parse('2026-11-18T07:30:00Z'), '2026-W46', s)).toBe('2026-W47'); // catching up in the middle of the week
    expect(reportDue(Date.parse('2026-11-22T07:30:00Z'), null, { ...s, weekday: 7, hour: 10 })).toBeNull();
  });
  it('does not send out of time: a missed report is caught up only during the first days', () => {
    expect(reportDue(Date.parse('2026-11-19T07:30:00Z'), null, s)).toBeNull(); // Thursday: too late for week 47
    expect(reportDue(Date.parse('2026-11-22T13:53:00Z'), null, s)).toBeNull(); // Sunday, fresh install: nothing
    expect(reportDue(Date.parse('2026-11-23T07:30:00Z'), null, s)).toBe('2026-W48'); // next Monday
    expect(reportDue(Date.parse('2026-11-17T07:30:00Z'), null, { ...s, catchUpDays: 1 })).toBeNull(); // Tuesday, Monday only
    expect(reportDue(Date.parse('2026-11-22T13:53:00Z'), null, { ...s, catchUpDays: 7 })).toBe('2026-W47'); // former behaviour
  });
  it('one pass: sending, failure, new attempt one hour later', async () => {
    let t = Date.parse('2026-11-16T09:00:00Z');
    let last: string | null = null;
    const log = vi.fn();
    const send = vi.fn().mockRejectedValueOnce(new Error('smtp')).mockResolvedValueOnce(false).mockResolvedValue(true);
    const tick = weeklyTick({ schedule: s, getLastSent: async () => last, setLastSent: async (w) => void (last = w), send, now: () => t, log });
    expect(await tick()).toBe('failed');
    expect(await tick()).toBe('skipped'); // less than one hour later
    t += 3_600_000;
    expect(await tick()).toBe('failed');
    t += 3_600_000;
    expect(await tick()).toBe('sent');
    expect(last).toBe('2026-W47');
    expect(await tick()).toBe('skipped');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('smtp'));
    expect(await weeklyTick({ schedule: s, getLastSent: async () => null, setLastSent: async () => {}, send: async () => { throw 'text'; } })()).not.toBe('sent');
  });
  it('periodic check and stop', async () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => true);
    const log = vi.fn();
    const stop = startWeeklyReport({ schedule: { weekday: 1, hour: 0, timeZone: 'UTC' }, getLastSent: async () => { throw new Error('database'); }, setLastSent: async () => {}, send, now: () => NOW, intervalMs: 1000, log });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('database'));
    stop();
    const stop2 = startWeeklyReport({ schedule: s, getLastSent: async () => null, setLastSent: async () => {}, send });
    stop2();
    vi.useRealTimers();
  });
});

describe('bot filter', () => {
  it('resolves defaults and custom config', () => {
    const d = resolveBotFilter(undefined);
    expect(d.enabled).toBe(true);
    expect(d.languages).toEqual([]);
    expect(resolveBotFilter({ enabled: false }).enabled).toBe(false);
    expect(resolveBotFilter({ languages: ['zh', 'ru'] }).languages).toEqual(['zh', 'ru']);
    expect(resolveBotFilter({}).enabled).toBe(true);
  });
  it('detects bot languages by prefix', () => {
    expect(isBot('zh-CN', ['zh'])).toBe(true);
    expect(isBot('zh-TW', ['zh'])).toBe(true);
    expect(isBot('zh', ['zh'])).toBe(true);
    expect(isBot('ZH-CN', ['zh'])).toBe(true); // case insensitive
    expect(isBot('fr', ['zh'])).toBe(false);
    expect(isBot('fr-FR', ['zh'])).toBe(false);
    expect(isBot('en-US', ['zh'])).toBe(false);
    expect(isBot('', ['zh'])).toBe(false);
    expect(isBot('ru-RU', ['zh', 'ru'])).toBe(true);
  });
  it('filters items by language prefix', () => {
    const items = [
      { key: 'zh-CN', label: null, value: 150, previous: null },
      { key: 'fr', label: null, value: 50, previous: null },
      { key: 'en-US', label: null, value: 30, previous: null },
      { key: 'zh-TW', label: null, value: 10, previous: null },
    ];
    const filtered = filterItems(items, ['zh']);
    expect(filtered).toHaveLength(2);
    expect(filtered.map((i) => i.key)).toEqual(['fr', 'en-US']);
  });
  it('subtracts bot page views from page items', () => {
    const items = [
      { key: '/contact', label: 'Contact', value: 100, previous: null },
      { key: '/', label: 'Home', value: 50, previous: null },
      { key: '/about', label: 'About', value: 20, previous: null },
    ];
    const botPages = new Map([
      ['/contact', 80],
      ['/', 5],
      ['/nonexistent', 10],
    ]);
    const result = subtractPageItems(items, botPages);
    expect(result).toHaveLength(3);
    expect(result.find((i) => i.key === '/contact')?.value).toBe(20);
    expect(result.find((i) => i.key === '/')?.value).toBe(45);
    expect(result.find((i) => i.key === '/about')?.value).toBe(20);
  });
  it('removes page items that reach zero', () => {
    const items = [{ key: '/spam', label: null, value: 10, previous: null }];
    expect(subtractPageItems(items, new Map([['/spam', 10]]))).toHaveLength(0);
    expect(subtractPageItems(items, new Map([['/spam', 20]]))).toHaveLength(0);
  });
  it('subtracts series element by element, floored at zero', () => {
    expect(subtractSeries([10, 20, 5], [3, 25, 0])).toEqual([7, 0, 5]);
    expect(subtractSeries([10, 20], [3])).toEqual([7, 20]);
    expect(subtractSeries([], [1, 2])).toEqual([]);
  });
  it('emptyOverview includes botFilter: null', () => {
    const range = resolveRange({ days: 7 }, 'UTC', NOW);
    const o = emptyOverview(range, 'not-configured', null, NOW);
    expect(o.botFilter).toBeNull();
  });
  it('a real French visitor from YouTube is never caught', () => {
    // French browser language is never matched by the zh filter
    expect(isBot('fr', ['zh'])).toBe(false);
    expect(isBot('fr-FR', ['zh'])).toBe(false);
    // UTM-tagged traffic is unaffected: the filter only looks at language, not at referrer/UTM
  });
  it('empty languages: filter is a no-op', () => {
    const d = resolveBotFilter(undefined);
    expect(d.languages).toEqual([]);
    // isBot returns false for every language when prefixes are empty
    expect(isBot('zh-CN', [])).toBe(false);
    expect(isBot('fr', [])).toBe(false);
    expect(isBot('', [])).toBe(false);
  });
  it('queryBotTotals: sums stats for each bot language found in the breakdown', async () => {
    const responses: Record<string, Record<string, unknown>> = {
      'c.language=zh-CN': { pageviews: 50, visitors: 40, visits: 45, bounces: 44, totaltime: 10 },
      'c.language=zh-TW': { pageviews: 10, visitors: 8, visits: 9, bounces: 8, totaltime: 2 },
    };
    const umami: UmamiClient = {
      config: { url: '', websiteId: '', apiKey: 'k' },
      get: async <T>(_path: string, params?: Record<string, string | number | undefined>) => responses[params?.['query'] as string] as T,
      metric: async () => [],
      reset: () => {},
    };
    const languages = [
      { key: 'zh-CN', label: null, value: 150, previous: null },
      { key: 'fr', label: null, value: 50, previous: null },
      { key: 'zh-TW', label: null, value: 10, previous: null },
    ];
    const { totals, langs } = await queryBotTotals(umami, languages, ['zh'], 0, NOW);
    expect(langs).toEqual(['zh-CN', 'zh-TW']);
    expect(totals.pageviews).toBe(60);
    expect(totals.visits).toBe(54);
    expect(totals.visitors).toBe(48);
  });
  it('queryBotTotals: returns zero when no bot language is present', async () => {
    const umami: UmamiClient = {
      config: { url: '', websiteId: '', apiKey: 'k' },
      get: async () => { throw new Error('should not be called'); },
      metric: async () => [],
      reset: () => {},
    };
    const languages = [{ key: 'fr', label: null, value: 50, previous: null }];
    const { totals, langs } = await queryBotTotals(umami, languages, ['zh'], 0, NOW);
    expect(langs).toEqual([]);
    expect(totals.visits).toBe(0);
  });
  it('queryBotSeries: merges pageviews and sessions from multiple bot languages', async () => {
    const umami: UmamiClient = {
      config: { url: '', websiteId: '', apiKey: 'k' },
      get: async <T>() => ({ pageviews: [{ x: '2026-11-15', y: 3 }, { x: '2026-11-16', y: 5 }], sessions: [{ x: '2026-11-15', y: 2 }] }) as T,
      metric: async () => [],
      reset: () => {},
    };
    const result = await queryBotSeries(umami, ['zh-CN'], 0, NOW, 'day', 'UTC');
    expect(result.pageviews).toEqual([{ x: '2026-11-15', y: 3 }, { x: '2026-11-16', y: 5 }]);
    expect(result.sessions).toEqual([{ x: '2026-11-15', y: 2 }]);
  });
  it('queryBotSeries: returns empty arrays when no bot languages', async () => {
    const umami: UmamiClient = {
      config: { url: '', websiteId: '', apiKey: 'k' },
      get: async () => { throw new Error('should not be called'); },
      metric: async () => [],
      reset: () => {},
    };
    const result = await queryBotSeries(umami, [], 0, NOW, 'day', 'UTC');
    expect(result.pageviews).toEqual([]);
    expect(result.sessions).toEqual([]);
  });
  it('queryBotPages: sums page views across bot languages', async () => {
    const responses: Record<string, { x: string; y: number }[]> = {
      'c.language=zh-CN': [{ x: '/fr/contact', y: 30 }, { x: '/en/contact', y: 10 }],
      'c.language=zh-TW': [{ x: '/fr/contact', y: 5 }],
    };
    const umami: UmamiClient = {
      config: { url: '', websiteId: '', apiKey: 'k' },
      get: async <T>() => ({}) as T,
      metric: async (_type: string, _a: number, _b: number, _limit?: number, extra?: Record<string, string>) =>
        responses[extra?.['query'] ?? ''] ?? [],
      reset: () => {},
    };
    const result = await queryBotPages(umami, ['zh-CN', 'zh-TW'], 0, NOW);
    const contact = result.find((p) => p.x === '/fr/contact');
    expect(contact?.y).toBe(35);
    expect(result.find((p) => p.x === '/en/contact')?.y).toBe(10);
  });
  it('queryBotPages: returns empty when no bot languages', async () => {
    const umami: UmamiClient = {
      config: { url: '', websiteId: '', apiKey: 'k' },
      get: async <T>() => ({}) as T,
      metric: async () => { throw new Error('should not be called'); },
      reset: () => {},
    };
    expect(await queryBotPages(umami, [], 0, NOW)).toEqual([]);
  });
  it('criteriaTexts: formats language list', () => {
    const texts = { stats: { botLanguages: 'Browser language: {langs}' } } as any;
    expect(criteriaTexts(['zh-CN', 'zh-TW'], texts)).toEqual(['Browser language: zh-CN, zh-TW']);
    expect(criteriaTexts([], texts)).toEqual([]);
  });
});
