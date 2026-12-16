using System.Text;
using Dg.Core.Abstractions;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Plugins.Contract;
using Dg.Core.Plugins.Manifest;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Jobs;

public sealed record FolderManifest(PluginManifest Manifest, JsValue Dg);

/// <summary>The plugin.toml reader of jobs/plugin-manifest.ts, over the unchanged Dg.Core manifest parser.</summary>
public static class PluginManifests
{
    public const string ManifestFile = "plugin.toml";
    public const int MaxManifestBytes = 64 * 1024;

    public static FolderManifest ParseFolderManifest(string text, string file)
    {
        PluginManifest manifest;
        try
        {
            manifest = ManifestParser.Parse(text, file);
        }
        catch (PluginContractException error)
        {
            throw new DaemonCliException(error.Message);
        }
        return new FolderManifest(manifest, ManifestDg(manifest));
    }

    public static FolderManifest? ReadFolderManifest(string dir)
    {
        ArgumentNullException.ThrowIfNull(dir);
        var file = Path.Join(dir, ManifestFile);
        return RegularFileRead.TryRead(file, MaxManifestBytes, out var bytes) switch
        {
            FileReadOutcome.Missing => null,
            FileReadOutcome.NotRegular => throw new DaemonCliException($"dg job: {file} is not a regular file. Next: replace it with a regular {ManifestFile}."),
            FileReadOutcome.TooLarge => throw new DaemonCliException($"dg job: {file} is larger than 64 KiB. Next: shrink {ManifestFile}."),
            _ => ParseFolderManifest(Encoding.UTF8.GetString(bytes), file),
        };
    }

    public static DeclaredJob JobFromManifest(PluginManifest manifest, DeclarationContext context, DateTimeOffset now, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(manifest);
        var dg = JsRecords.Object([new("dg", ManifestDg(manifest))]);
        var declaration = JobDeclarations.ParseJobDeclaration(dg, context, now, zone);
        if (!declaration.IsOk)
            throw new DaemonCliException($"dg job: {ManifestFile}: {declaration.Error}. Next: fix {ManifestFile}.");
        return declaration.Value.Jobs[0];
    }

    public static SourcePin? PinOf(PluginManifest? manifest) =>
        manifest?.Pin is { } pin ? new SourcePin(pin.Kind == PluginPinKind.Commit ? "commit" : "sha256", pin.Value) : null;

    public static void AssertManifestPin(SourcePin? declared, string sha)
    {
        ArgumentNullException.ThrowIfNull(sha);
        if (declared is not null && (declared.Kind != "commit" || declared.Value != sha))
            throw new DaemonCliException(
                $"dg job: {ManifestFile} pins {declared.Kind} {declared.Value}, which is not the checked-out commit {sha}. Next: remove the pin from {ManifestFile}, or set commit to {sha}."
            );
    }

    private static JsValue ManifestDg(PluginManifest manifest)
    {
        if (manifest.Kind != PluginKind.Job)
            throw new DaemonCliException(
                $"dg job: {ManifestFile} is a {KindText(manifest.Kind)} plugin, not a job. Next: set kind = \"job\" in {ManifestFile}."
            );
        if (manifest.Entry.Command is not { } command)
            throw new DaemonCliException(
                $"dg job: {ManifestFile} has a built-in entry, which has no argv. Next: set entry.command and entry.args in {ManifestFile}."
            );
        List<KeyValuePair<string, JsValue>> job =
        [
            new("argv", JsRecords.Strings([command, .. manifest.Entry.Args])),
            new("continuous", JsRecords.Bool(true)),
        ];
        if (manifest.Permissions.Credentials.Length > 0)
            job.Add(new("credentials", JsRecords.Strings(manifest.Permissions.Credentials)));
        return JsRecords.Object([new("jobs", JsRecords.Object([new(manifest.Name, JsRecords.Object(job))]))]);
    }

    private static string KindText(PluginKind kind) =>
        kind switch
        {
            PluginKind.Hook => "hook",
            PluginKind.Job => "job",
            _ => "skill",
        };
}
