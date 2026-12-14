using Dg.Core.Json;

namespace Dg.Daemon.Tests.Jobs;

internal static class JobFixtures
{
    public static readonly string[] Folders =
    [
        "config", "declaration", "manifest", "sources", "setup-answers", "sanitize", "parse", "duration", "idle",
        "backoff", "env-file", "launcher-env", "feed", "refresh",
    ];

    public static JsValue Load(string folder) => FixtureJson.Load("jobs", folder, "rows.json");

    public static IReadOnlyList<JsValue> Rows(string folder) => Load(folder).List("rows");

    public static IReadOnlyList<JsValue> Rows(string folder, string op) =>
        [.. Rows(folder).Where(row => row.Text("op") == op)];

    public static IReadOnlyList<JsValue> CronRows() => FixtureJson.Load("cron", "next-run.json").List("rows");

    public static TheoryData<string> Names(string folder, string op)
    {
        var data = new TheoryData<string>();
        foreach (var row in Rows(folder, op))
            data.Add(row.Text("name"));
        return data;
    }

    public static JsValue Row(string folder, string name) =>
        Rows(folder).Single(row => row.Text("name") == name);

    public static JsValue Parse(string json) => JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(json));

    public static string Compact(JsValue value) => System.Text.Encoding.UTF8.GetString(JsJson.Stringify(value));
}
