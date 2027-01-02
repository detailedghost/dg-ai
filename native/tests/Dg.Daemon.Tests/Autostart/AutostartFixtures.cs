using System.Text.Json;
using Dg.Daemon.Autostart;

namespace Dg.Daemon.Tests.Autostart;

internal sealed record UnitCase(string Name, string Kind, AutostartSpec Spec, IReadOnlyDictionary<string, string> XdgEnv, string? Text, byte[]? Bytes);

internal sealed record CommandCase(string Name, string Function, AutostartKind Kind, int Uid, string? UnitPath, string[][]? Argv, bool Throws);

internal static class AutostartFixtures
{
    public static string Folder => RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "autostart");

    public static IReadOnlyList<UnitCase> Units() => Cases("autostart-units.json", ToUnit);

    public static IReadOnlyList<CommandCase> Commands() => Cases("autostart-commands.json", ToCommand);

    public static TheoryData<string> UnitNames() => Names(Units().Select(item => item.Name));

    public static TheoryData<string> CommandNames() => Names(Commands().Select(item => item.Name));

    public static string SeedUnit(string path, string text)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, text);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead);
        return path;
    }

    public static AutostartKind KindOf(string kind) =>
        kind switch
        {
            "systemd" => AutostartKind.Systemd,
            "launchd" => AutostartKind.Launchd,
            "task" => AutostartKind.Task,
            _ => throw new InvalidOperationException($"unknown autostart kind {kind}"),
        };

    private static TheoryData<string> Names(IEnumerable<string> names)
    {
        var data = new TheoryData<string>();
        foreach (var name in names)
            data.Add(name);
        if (data.Count == 0)
            data.Add("no autostart fixture on disk");
        return data;
    }

    private static IReadOnlyList<T> Cases<T>(string file, Func<JsonElement, T> convert)
    {
        var path = Path.Combine(Folder, file);
        if (!File.Exists(path))
            return [];
        using var document = JsonDocument.Parse(File.ReadAllBytes(path));
        return [.. document.RootElement.GetProperty("cases").EnumerateArray().Select(convert)];
    }

    private static UnitCase ToUnit(JsonElement item)
    {
        var spec = item.GetProperty("spec");
        var xdg = item.TryGetProperty("xdgEnv", out var env)
            ? env.EnumerateObject().ToDictionary(pair => pair.Name, pair => pair.Value.GetString()!, StringComparer.Ordinal)
            : [];
        return new UnitCase(
            item.GetProperty("name").GetString()!,
            item.GetProperty("kind").GetString()!,
            new AutostartSpec
            {
                Name = spec.GetProperty("name").GetString()!,
                Argv = [.. spec.GetProperty("argv").EnumerateArray().Select(value => value.GetString()!)],
                DgHome = spec.TryGetProperty("dgHome", out var home) ? home.GetString() : null,
                LogPath = spec.GetProperty("logPath").GetString()!,
                RestartPreventExitStatus = spec.TryGetProperty("restartPreventExitStatus", out var codes)
                    ? [.. codes.EnumerateArray().Select(value => value.GetInt32())]
                    : null,
                GaveUpArgv = spec.TryGetProperty("gaveUpArgv", out var gaveUp) ? [.. gaveUp.EnumerateArray().Select(value => value.GetString()!)] : null,
            },
            xdg,
            item.TryGetProperty("text", out var text) ? text.GetString() : null,
            item.TryGetProperty("bytesBase64", out var bytes) ? Convert.FromBase64String(bytes.GetString()!) : null
        );
    }

    private static CommandCase ToCommand(JsonElement item) =>
        new(
            item.GetProperty("name").GetString()!,
            item.GetProperty("fn").GetString()!,
            KindOf(item.GetProperty("kind").GetString()!),
            item.GetProperty("uid").GetInt32(),
            item.TryGetProperty("unitPath", out var path) && path.ValueKind == JsonValueKind.String ? path.GetString() : null,
            item.TryGetProperty("argv", out var argv) ? [.. argv.EnumerateArray().Select(row => row.EnumerateArray().Select(word => word.GetString()!).ToArray())] : null,
            item.TryGetProperty("throws", out var throws) && throws.GetBoolean()
        );
}
