using Dg.Core.Config;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Settings;

public sealed record AddPhiSite(long RequestId, string Site) : IDaemonEffect;

public sealed record PhiSiteAdded(long RequestId, string? Error) : IDaemonMessage;

/// <summary>Writes config.toml off the turn thread, because the lock of the file can be held for seconds.</summary>
public sealed class SettingsInterpreter(ConfigLocation location) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is AddPhiSite;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        var add = (AddPhiSite)effect;
        _ = Task.Run(() => poster.Post(new PhiSiteAdded(add.RequestId, Add(add.Site))));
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
