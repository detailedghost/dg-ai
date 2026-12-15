using System.Text.Json;

namespace Dg.Daemon.Tests.Commands;

internal sealed record CommandCase(string Name, JsonElement Body)
{
    public string[] Argv => [.. Body.GetProperty("argv").EnumerateArray().Select(value => value.GetString()!)];

    public string Platform => Body.TryGetProperty("platform", out var value) ? value.GetString()! : "linux";

    public JsonElement Expect => Body.GetProperty("expect");

    public bool Has(string property) => Body.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.Object;
}

internal static class CommandFixtures
{
    private static readonly string[] Prefixes = ["lifecycle-", "autostart-", "completion-", "job-"];

    public static readonly string[] RequiredNames =
    [
        "status-no-daemon",
        "status-silent-daemon",
        "status-nested-empty-array-and-non-ascii",
        "start-live-daemon",
        "start-live-daemon-json",
        "start-live-daemon-other-version",
        "start-wsl-nat",
        "stop-pid-not-signalable",
        "stop-dead-pid",
        "stop-silent-without-force",
        "stop-force-win32",
        "restart-started-line",
        "autostart-wsl-task-xml",
        "autostart-unmanaged-hand-over-hint",
        "autostart-unmanaged-stop-first-hint",
        "autostart-program-missing",
        "autostart-unit-current",
        "origin-show-none",
        "origin-clear",
        "sessions-clear-0",
        "sessions-clear-1",
        "sessions-clear-2",
        "completion-bash",
        "completion-zsh",
        "completion-fish",
        "job-add-continuous",
        "job-add-every-feed-timeout",
        "job-add-schedule-with-every",
        "job-add-continuous-with-every",
        "job-add-no-mode",
        "job-add-no-command",
        "job-add-bad-name",
        "job-add-duplicate-name",
        "job-add-prefix-taken-by-grant",
        "job-add-executable-not-found",
        "job-add-executable-not-executable",
        "job-add-executable-mode-641",
        "job-add-executable-not-on-path",
        "job-remove-existing",
        "job-remove-unknown",
        "job-list-empty",
        "job-list-seeded",
        "job-list-json-seeded",
        "job-status-named-json",
        "job-status-unknown",
        "job-disable-enabled",
        "job-enable-setup-refused",
        "job-start-no-daemon",
        "job-update-every",
        "job-update-nothing-to-change",
        "job-update-credentials-null-member",
        "job-update-credential-env-array-value",
        "job-update-credential-env-number-value",
        "job-update-credentials-merge",
        "job-logs-default-tail-of-40",
        "job-logs-n-0",
        "job-logs-n-007",
        "job-logs-missing-log",
    ];

    public static bool IsJob(string name) => name.StartsWith("job-", StringComparison.Ordinal);

    public static bool IsSource(string name) => name.StartsWith("job-source-", StringComparison.Ordinal);

    public static TheoryData<string> SourceNames()
    {
        var data = new TheoryData<string>();
        foreach (var item in All().Where(item => IsSource(item.Name)))
            data.Add(item.Name);
        if (data.Count == 0)
            data.Add("no job source fixture on disk");
        return data;
    }

    public static string Folder => RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "commands");

    public static IReadOnlyList<CommandCase> All() =>
        Directory.Exists(Folder)
            ? [
                .. Directory
                    .EnumerateFiles(Folder, "*.json")
                    .Where(file => Prefixes.Any(prefix => Path.GetFileName(file).StartsWith(prefix, StringComparison.Ordinal)))
                    .Order(StringComparer.Ordinal)
                    .SelectMany(file => JsonDocument.Parse(File.ReadAllBytes(file)).RootElement.GetProperty("cases").EnumerateArray().Select(item => new CommandCase(item.GetProperty("name").GetString()!, item.Clone()))),
            ]
            : [];

    public static TheoryData<string> Names()
    {
        var data = new TheoryData<string>();
        foreach (var item in All().Where(item => !IsJob(item.Name)))
            data.Add(item.Name);
        if (data.Count == 0)
            data.Add("no command fixture on disk");
        return data;
    }

    public static TheoryData<string> JobNames()
    {
        var data = new TheoryData<string>();
        foreach (var item in All().Where(item => IsJob(item.Name) && !IsSource(item.Name)))
            data.Add(item.Name);
        if (data.Count == 0)
            data.Add("no job fixture on disk");
        return data;
    }
}
