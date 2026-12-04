using System.Text.Json.Nodes;

namespace StatsKit;

/// <summary>
/// Bot traffic detection and removal. When enabled, the overview subtracts bot traffic from every figure (totals, series,
/// breakdowns) and reports what was removed. The filter works post-query: it makes a few extra Umami calls filtered to the
/// bot criteria, then subtracts those numbers from the main results.
///
/// No language is excluded by default — each site configures its own criteria.
/// Example for a French-only site: <c>Languages = ["zh"]</c> (catches zh-CN, zh-TW, zh-HK…).
/// </summary>
internal static class BotFilterLogic
{
    /// <summary>True when the language code matches one of the bot prefixes (case-insensitive).</summary>
    internal static bool IsBot(string language, IReadOnlyList<string> prefixes) =>
        prefixes.Any(p => language.StartsWith(p, StringComparison.OrdinalIgnoreCase));

    /// <summary>Umami <c>query</c> parameter that selects sessions whose language equals <paramref name="lang"/>.</summary>
    private static KeyValuePair<string, string> LangQuery(string lang) => new("query", $"c.language={lang}");

    private static KeyValuePair<string, string> P(string k, double v) => new(k, Js.Str(v));
    private static KeyValuePair<string, string> P(string k, string v) => new(k, v);

    /// <summary>
    /// Queries Umami for bot traffic totals by summing stats for each bot language found in the language breakdown.
    /// Returns the totals to subtract and the list of bot language codes actually found.
    /// </summary>
    internal static async Task<(Totals Totals, List<string> Langs)> QueryBotTotalsAsync(
        UmamiClient umami, IReadOnlyList<Item> languages, IReadOnlyList<string> prefixes,
        double startAt, double endAt, CancellationToken ct)
    {
        var botLangs = languages.Where(l => IsBot(l.Key, prefixes)).Select(l => l.Key).ToList();
        if (botLangs.Count == 0) return (Totals.Zero, []);

        var tasks = botLangs.Select(lang => Settle(
            umami.GetAsync("stats", [P("startAt", startAt), P("endAt", endAt), LangQuery(lang)], ct), null));
        var results = await Task.WhenAll(tasks).ConfigureAwait(false);

        var sum = Totals.Zero;
        foreach (var r in results)
            if (r is not null)
                sum = Add(sum, UmamiClient.ParseStats(r));

        return (sum, botLangs);
    }

    /// <summary>Queries bot page views per slot (for series subtraction).</summary>
    internal static async Task<(List<Point> Pageviews, List<Point> Sessions)> QueryBotSeriesAsync(
        UmamiClient umami, List<string> botLangs, double startAt, double endAt,
        string unit, string timezone, CancellationToken ct)
    {
        if (botLangs.Count == 0) return ([], []);

        var tasks = botLangs.Select(lang => Settle(
            umami.GetAsync("pageviews", [P("startAt", startAt), P("endAt", endAt), P("unit", unit), P("timezone", timezone), LangQuery(lang)], ct),
            null));
        var results = await Task.WhenAll(tasks).ConfigureAwait(false);

        var pvMap = new Dictionary<string, double>();
        var sessMap = new Dictionary<string, double>();
        foreach (var r in results)
        {
            if (r is null) continue;
            foreach (var p in UmamiClient.Points(UmamiClient.At(r, "pageviews")))
                pvMap[p.X] = pvMap.GetValueOrDefault(p.X) + p.Y;
            foreach (var p in UmamiClient.Points(UmamiClient.At(r, "sessions")))
                sessMap[p.X] = sessMap.GetValueOrDefault(p.X) + p.Y;
        }

        return (
            pvMap.Select(e => new Point(e.Key, e.Value)).ToList(),
            sessMap.Select(e => new Point(e.Key, e.Value)).ToList());
    }

    /// <summary>Queries which pages bots visited (for breakdown subtraction).</summary>
    internal static async Task<List<Point>> QueryBotPagesAsync(
        UmamiClient umami, List<string> botLangs, double startAt, double endAt, CancellationToken ct)
    {
        if (botLangs.Count == 0) return [];

        var tasks = botLangs.Select(lang => Settle(
            umami.MetricAsync("path", startAt, endAt, 500, ct, [LangQuery(lang)]), []));
        var results = await Task.WhenAll(tasks).ConfigureAwait(false);

        var map = new Dictionary<string, double>();
        foreach (var pts in results)
            foreach (var p in pts)
                map[p.X] = map.GetValueOrDefault(p.X) + p.Y;

        return map.Select(e => new Point(e.Key, e.Value)).ToList();
    }

    /// <summary>Removes bot items from a breakdown list (items whose key matches a bot prefix).</summary>
    internal static List<Item> FilterItems(IReadOnlyList<Item> items, IReadOnlyList<string> prefixes) =>
        items.Where(i => !IsBot(i.Key, prefixes)).ToList();

    /// <summary>Subtracts bot page views from a page breakdown (by path key).</summary>
    internal static List<Item> SubtractPageItems(IReadOnlyList<Item> items, Dictionary<string, double> botPages) =>
        items.Select(item =>
        {
            var bot = botPages.GetValueOrDefault(item.Key);
            return bot > 0 ? item with { Value = Math.Max(0, item.Value - bot) } : item;
        }).Where(i => i.Value > 0).ToList();

    /// <summary>Subtracts bot values from a number list, element by element.</summary>
    internal static List<double> SubtractSeries(IReadOnlyList<double> series, IReadOnlyList<double> bot) =>
        series.Select((v, i) => Math.Max(0, v - (i < bot.Count ? bot[i] : 0))).ToList();

    /// <summary>Builds the human-readable criteria list for the response.</summary>
    internal static List<string> CriteriaTexts(List<string> botLangs, Texts texts)
    {
        if (botLangs.Count == 0) return [];
        var langList = string.Join(", ", botLangs);
        return [texts["stats.botLanguages"].Replace("{langs}", langList)];
    }

    internal static Totals Add(Totals a, Totals b) => new(
        a.Pageviews + b.Pageviews, a.Visitors + b.Visitors, a.Visits + b.Visits,
        a.Bounces + b.Bounces, a.Totaltime + b.Totaltime);

    internal static Totals Sub(Totals a, Totals b) => new(
        Math.Max(0, a.Pageviews - b.Pageviews), Math.Max(0, a.Visitors - b.Visitors),
        Math.Max(0, a.Visits - b.Visits), Math.Max(0, a.Bounces - b.Bounces),
        Math.Max(0, a.Totaltime - b.Totaltime));

    private static async Task<T> Settle<T>(Task<T> task, T fallback)
    {
        try { return await task.ConfigureAwait(false); }
        catch { return fallback; }
    }

    /// <summary>
    /// Applies the bot filter to a completed overview. Modifies nothing when the filter is off or no bot traffic is found.
    /// Same algorithm as the Node server (<c>buildOverview</c> in <c>overview.ts</c>).
    /// </summary>
    internal static async Task<StatsOverview> ApplyAsync(
        StatsOverview overview, UmamiClient umami, BotFilterOptions opts, Texts texts,
        PagesOptions pagesOpts, double now, CancellationToken ct)
    {
        if (!opts.Enabled || opts.Languages.Count == 0) return overview;

        var range = overview.Range;
        double from = Js.ParseInstant(range.From), to = Js.ParseInstant(range.To);
        double pFrom = Js.ParseInstant(range.PreviousFrom), pTo = Js.ParseInstant(range.PreviousTo);
        var tz = range.TimeZone;
        var unit = range.Unit;

        // 1. Identify bot languages actually present
        var languageItems = overview.Breakdowns.Languages;
        var (botTotals, botLangs) = await QueryBotTotalsAsync(umami, languageItems, opts.Languages, from, to, ct).ConfigureAwait(false);
        if (botLangs.Count == 0 || botTotals.Visits == 0) return overview;

        // 2. Query bot data for previous period, series, 24h, hourly (heatmap) and pages — all in parallel
        var needPrev = overview.Previous is not null;
        var emptyPts = (Pageviews: new List<Point>(), Sessions: new List<Point>());
        var botPrevTask = needPrev
            ? QueryBotTotalsAsync(umami, languageItems, opts.Languages, pFrom, pTo, ct).ContinueWith(t => t.IsCompletedSuccessfully ? t.Result.Totals : (Totals?)null, TaskScheduler.Default)
            : Task.FromResult<Totals?>(null);
        var botSerTask = Settle(QueryBotSeriesAsync(umami, botLangs, from, to, unit, tz, ct), emptyPts);
        var botSer24Task = Settle(QueryBotSeriesAsync(umami, botLangs, now - Time.Day, now, "hour", tz, ct), emptyPts);
        var botSerHourlyTask = unit != "hour"
            ? Settle(QueryBotSeriesAsync(umami, botLangs, from, to, "hour", tz, ct), emptyPts)
            : Task.FromResult(emptyPts);
        var skipHourly = unit == "hour";
        var botPagesTask = Settle(QueryBotPagesAsync(umami, botLangs, from, to, ct), new List<Point>());

        await Task.WhenAll(botPrevTask, botSerTask, botSer24Task, botSerHourlyTask, botPagesTask).ConfigureAwait(false);
        var botPrevTotals = botPrevTask.Result;
        var botSer = botSerTask.Result;
        var botSer24 = botSer24Task.Result;
        var botSerHourly = skipHourly ? ((List<Point> Pageviews, List<Point> Sessions)?)null : botSerHourlyTask.Result;
        var botPagePts = botPagesTask.Result;

        // 3. Subtract from totals
        var totals = Sub(overview.Totals, botTotals);
        var previous = overview.Previous is not null && botPrevTotals is not null
            ? Sub(overview.Previous, botPrevTotals) : overview.Previous;

        // 4. Subtract from series
        var slots = overview.Series.Slots;
        var s24 = overview.Last24h.Slots;
        var series = overview.Series with
        {
            Pageviews = SubtractSeries(overview.Series.Pageviews, Overview.AlignSeries(slots.ToList(), botSer.Pageviews, unit, tz)),
            Visitors = SubtractSeries(overview.Series.Visitors, Overview.AlignSeries(slots.ToList(), botSer.Sessions, unit, tz)),
        };
        var last24h = overview.Last24h with
        {
            Pageviews = SubtractSeries(overview.Last24h.Pageviews, Overview.AlignSeries(s24.ToList(), botSer24.Pageviews, "hour", tz)),
            Visitors = SubtractSeries(overview.Last24h.Visitors, Overview.AlignSeries(s24.ToList(), botSer24.Sessions, "hour", tz)),
        };

        // 5. Subtract from heatmap
        var heatmap = overview.Heatmap;
        var heatSource = botSerHourly ?? botSer!;
        if (heatSource.Pageviews.Count > 0)
        {
            var botHeatmap = Overview.Heatmap(heatSource.Pageviews, tz);
            var grid = new List<IReadOnlyList<double>>();
            for (var d = 0; d < 7; d++)
            {
                var row = new double[24];
                for (var h = 0; h < 24; h++)
                    row[h] = Math.Max(0, overview.Heatmap[d][h] - botHeatmap[d][h]);
                grid.Add(row);
            }
            heatmap = grid;
        }

        // 6. Filter breakdowns: remove bot languages, subtract bot pages
        var languages = FilterItems(overview.Breakdowns.Languages, opts.Languages);
        var pages = overview.Breakdowns.Pages;
        var botPageMap = new Dictionary<string, double>();
        foreach (var p in botPagePts)
        {
            // Apply logical path grouping (same as Node: logicalPath then aggregate)
            if (Overview.LogicalPath(p.X, pagesOpts) is { } l)
                botPageMap[l.Page] = botPageMap.GetValueOrDefault(l.Page) + p.Y;
        }
        if (botPageMap.Count > 0) pages = SubtractPageItems(overview.Breakdowns.Pages, botPageMap);

        var breakdowns = overview.Breakdowns with { Languages = languages, Pages = pages };

        // 7. Build the bot filter descriptor
        var botFilter = new BotFilter(true, CriteriaTexts(botLangs, texts), botTotals, botPrevTotals);

        return overview with
        {
            Totals = totals,
            Previous = previous,
            Series = series,
            Last24h = last24h,
            Heatmap = heatmap,
            Breakdowns = breakdowns,
            BotFilter = botFilter,
        };
    }
}
