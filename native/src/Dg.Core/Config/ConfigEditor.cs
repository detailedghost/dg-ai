using Dg.Core.Credentials;
using Tomlyn.Model;

namespace Dg.Core.Config;

public static class ConfigEditor
{
    private const int Tries = 3;

    /// <summary>Adds one site to pw.phi_sites; gives the refusal text, or null when the file lists the site.</summary>
    public static string? AddPhiSite(ConfigLocation location, string site)
    {
        ArgumentNullException.ThrowIfNull(location);
        return location.WaitsForMigration
            ? $"dg config: {location.File} does not exist yet, and older config files still wait to move into it. Next: run dg doctor so the move runs, then run this again."
            : Set(location.File, "pw.phi_sites", toml => toml.PwPhiSites.Contains(site) ? null : (string[])[.. toml.PwPhiSites, site]);
    }

    /// <summary>Sets one key after the full check; gives the refusal text, or null when it is saved. A null value changes nothing.</summary>
    public static string? Set(string file, string key, Func<DgToml, object?> valueOf)
    {
        ArgumentNullException.ThrowIfNull(key);
        ArgumentNullException.ThrowIfNull(valueOf);
        for (var attempt = 1; ; attempt++)
        {
            var text = File.Exists(file) ? File.ReadAllText(file) : "";
            var current = DgConfig.Parse(text, file);
            if (!current.IsOk)
                return ConfigErrorText.Render(current.Error!);
            var raw = RawToml.Parse(text);
            if (ConfigRules.IsInvalid(key))
                return $"dg config: {key} is not a valid key. Next: use dotted names such as install.cli_only.";
            if (valueOf(current.Value!) is not { } value)
                return null;
            if (Place(raw, key, value) is { } problem)
                return problem;
            var next = TomlWriter.Stringify(raw);
            var checkedText = DgConfig.Parse(next, file);
            if (!checkedText.IsOk)
                return ConfigErrorText.Render(checkedText.Error!);
            try
            {
                if (ConfigFileWriter.TryReplace(file, text, next))
                    return null;
            }
            catch (ConfigRefusedException refused)
            {
                return refused.Message;
            }
            if (attempt >= Tries)
                return $"dg config: {file} kept changing while dg wrote it. Next: run the command again.";
        }
    }

    private static string? Place(TomlTable raw, string key, object value)
    {
        var parts = key.Split('.');
        var node = raw;
        for (var index = 0; index < parts.Length - 1; index++)
        {
            var part = parts[index];
            if (!node.TryGetValue(part, out var next))
            {
                var created = new TomlTable();
                node[part] = created;
                node = created;
                continue;
            }
            if (next is not TomlTable table || SecretRef.TryRead(next, out _))
                return $"dg config: {key} is inside {part}, which is not a table. Next: run dg config edit.";
            node = table;
        }
        node[parts[^1]] = value;
        return null;
    }
}
