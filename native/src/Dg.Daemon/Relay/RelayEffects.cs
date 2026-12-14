using Dg.Core.Credentials;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Relay;

public sealed record DeleteStagedAsset(string SessionId, string AssetId) : IDaemonEffect;

/// <summary>Runs one inbox profile or cache operation; <c>Value</c> holds the profile JSON or the cache text to store.</summary>
public sealed record InboxStoreCall(long Requester, string SessionId, string RequestId, string Operation) : IStoreEffect, IQuietEffect
{
    public string? Name { get; init; }

    public string? Provider { get; init; }

    public Secret? Value { get; init; }
}

/// <summary>The JSON text of the operation's value; it is null for a set.</summary>
public sealed record InboxStoreAnswered(InboxStoreCall Call, Secret? Json) : IDaemonMessage;

/// <summary>Stands in for the staged-asset delete until the assets area lands.</summary>
public sealed class DeleteStagedAssetInterpreter : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is DeleteStagedAsset;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster) => null;
}
