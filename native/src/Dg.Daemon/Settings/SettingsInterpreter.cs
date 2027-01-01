using Dg.Core.Config;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Settings;

public sealed record AddPhiSite(long RequestId, string Site) : IDaemonEffect;

public sealed record ListPhiSites(long RequestId) : IDaemonEffect;

public sealed record PhiSitesListed(long RequestId, PhiSitesRead Read) : IDaemonMessage;

public sealed record PhiSiteAdded(long RequestId, string? Error) : IDaemonMessage;

/// <summary>Reads and writes config.toml off the turn thread, because the lock of the file can be held for seconds.</summary>
public sealed class SettingsInterpreter(ConfigLocation location) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is AddPhiSite or ListPhiSites;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        _ = Task.Run(() =>
            poster.Post(
                effect is AddPhiSite add
                    ? new PhiSiteAdded(add.RequestId, Add(add.Site))
                    : new PhiSitesListed(((ListPhiSites)effect).RequestId, new FactSources(location.Paths).PwPhiSites())
            )
        );
        return null;
    }

    private string? Add(string site)
    {
        try
        {
            return ConfigEditor.AddPhiSite(location, site);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return $"dg config: {location.File} could not be saved: {ex.Message.ReplaceLineEndings(" ")}";
        }
    }
}
