using System.Security.Cryptography;
using Dg.Core.Credentials;
using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed class FactSources(DgPaths paths)
{
    private const int IdBytes = 16;
    private const int TokenBytes = 32;
    private const int CodeBytes = 24;
    private const int NameDraws = 40;

    public Secret? OwnerToken => Dg.Core.Daemon.OwnerToken.Read(paths) is { } token ? new Secret(token) : null;

    public string? PinnedOrigin => OriginPin.Get(paths.DaemonConfigPath);

    public Dg.Core.Json.JsValue JobsConfig => ConfigStore.ReadTolerant(paths.DaemonConfigPath);

    public (Dg.Core.Json.JsValue Config, bool Unreadable) JobsConfigStrict
    {
        get
        {
            try
            {
                return (ConfigStore.ReadStrict(paths.DaemonConfigPath), false);
            }
            catch (Exception ex) when (ex is DaemonCliException or IOException or UnauthorizedAccessException)
            {
                return (ConfigStore.ReadTolerant(paths.DaemonConfigPath), true);
            }
        }
    }

    public PhiSitesRead PwPhiSites()
    {
        string text;
        try
        {
            text = File.ReadAllText(paths.ConfigTomlPath);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return new PhiSitesRead([], !FolderCanHold(paths.ConfigTomlPath));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return new PhiSitesRead([], true);
        }
        var loaded = Dg.Core.Config.DgConfig.Parse(text, paths.ConfigTomlPath);
        return loaded.IsOk ? new PhiSitesRead(loaded.Value!.PwPhiSites, false) : new PhiSitesRead([], true);
    }

    /// <summary>True when the nearest existing part of the path is a folder, so a missing file means that there is none.</summary>
    private static bool FolderCanHold(string file)
    {
        try
        {
            for (var probe = file; probe is not null; probe = Path.GetDirectoryName(probe))
            {
                if (new FileInfo(probe).LinkTarget is not null || Path.Exists(probe))
                    return Directory.Exists(probe);
            }
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    public RandomBlock NewRandomBlock()
    {
        var draws = new double[NameDraws];
        Span<byte> bytes = stackalloc byte[NameDraws * sizeof(ulong)];
        RandomNumberGenerator.Fill(bytes);
        for (var i = 0; i < draws.Length; i++)
            draws[i] = (BitConverter.ToUInt64(bytes.Slice(i * sizeof(ulong), sizeof(ulong))) >> 11) * (1.0 / (1UL << 53));
        return new RandomBlock(
            RandomNumberGenerator.GetBytes(IdBytes),
            RandomNumberGenerator.GetBytes(TokenBytes),
            RandomNumberGenerator.GetBytes(CodeBytes),
            draws
        );
    }
}
