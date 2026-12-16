using System.Runtime.InteropServices;
using Dg.Daemon.Log;
using Dg.Daemon.Relay;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Assets;

/// <summary>Runs the asset file, row and config effects on the runtime thread, one at a time as Bun does.</summary>
public sealed class AssetInterpreter(
    StoreInterpreter store,
    DaemonLogger logger,
    string configPath,
    string assetsDir,
    bool ownsRoot
)
    : IEffectInterpreter
{
    public const string SweepSkippedText =
        "skipping the startup asset sweep: the pid file names another daemon, which may still own the staged directories";

    private const long MaxEnvelopeBytes = DaemonDb.AssetHeaderBytes + ChatFormat.MaxAssetBytes;

    public bool Handles(IDaemonEffect effect) =>
        effect
            is StoreAsset
                or ServeAsset
                or DeleteAsset
                or DeleteStagedAsset
                or PruneSessionAssets
                or SweepStagedAssets
                or ReadAssetDirectory
                or SetAssetDirectory;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        switch (effect)
        {
            case StoreAsset upload:
                return Store(upload);
            case ServeAsset serve:
                return Serve(serve);
            case DeleteAsset delete:
                return new AssetDeleted(delete.RequestId, TryDelete(delete.SessionId, delete.AssetId, delete.At));
            case DeleteStagedAsset staged:
                TryDelete(staged.SessionId, staged.AssetId, staged.At);
                return null;
            case PruneSessionAssets prune:
                PruneQuietly(prune);
                return null;
            case SweepStagedAssets sweep:
                Sweep(sweep.At);
                return null;
            case ReadAssetDirectory read:
                return new AssetDirectoryAnswered(read.SocketId, read.SessionId, AssetDirectory.Setting(configPath, assetsDir), null);
            case SetAssetDirectory set:
                return SetDirectory(set);
            default:
                throw new InvalidOperationException($"the asset interpreter does not run {effect.GetType().Name}");
        }
    }

    private string Root() => AssetDirectory.Root(configPath, assetsDir);

    private IDaemonMessage Store(StoreAsset upload)
    {
        try
        {
            if (upload.Headroom != DaemonDb.AssetHeaderBytes || upload.Buffer.Length < upload.Headroom)
                throw new ArgumentException("the upload buffer has no room for the asset header", nameof(upload));
            var size = upload.Buffer.Length - upload.Headroom;
            if (size > ChatFormat.MaxAssetBytes)
                throw new AssetTooLargeException(size);
            AssetFiles.AssertFlat(upload.SessionId);
            AssetFiles.AssertFlat(upload.AssetId);
            var file = MemoryMarshal.AsMemory(upload.Buffer).Span;
            store.SealAssetBytes(upload.SessionId, upload.AssetId, file[..upload.Headroom], file[upload.Headroom..]);
            AssetFiles.Stage(Root(), upload.SessionId, upload.AssetId, file);
            store.InsertAsset(
                upload.SessionId,
                upload.AssetId,
                upload.Filename,
                AssetNames.ContentTypeOf(upload.Filename).ContentType,
                size,
                upload.At
            );
            return new AssetStored(upload.RequestId, upload.AssetId);
        }
        catch (AssetTooLargeException)
        {
            return new AssetStoreFailed(upload.RequestId, true, "AssetTooLargeError");
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return new AssetStoreFailed(upload.RequestId, false, ex is AssetPathUnsafeException ? "AssetPathUnsafeError" : "Error");
        }
    }

    private AssetResolved Serve(ServeAsset serve)
    {
        try
        {
            AssetFiles.AssertFlat(serve.SessionId);
            if (store.GetAsset(serve.SessionId, serve.AssetId) is not { } row)
                return new AssetResolved(serve.RequestId, AssetServeStatus.Unknown);
            if (row.State != "active")
                return new AssetResolved(serve.RequestId, AssetServeStatus.Pruned);
            if (!serve.SessionActive)
                return new AssetResolved(serve.RequestId, AssetServeStatus.SessionClosed);
            var path = AssetFiles.Resolve(Root(), serve.SessionId, row.Id);
            byte[] file;
            using (var stream = AssetFiles.OpenRead(path, row.Id))
            {
                var size = stream.Length;
                if (size > MaxEnvelopeBytes)
                    return new AssetResolved(serve.RequestId, AssetServeStatus.TooLarge);
                if (size < DaemonDb.AssetHeaderBytes)
                    return new AssetResolved(serve.RequestId, AssetServeStatus.Corrupt);
                file = new byte[size];
                stream.ReadExactly(file);
            }
            var plaintext = store.OpenAssetFile(serve.SessionId, row.Id, file);
            if (plaintext.Length > ChatFormat.MaxAssetBytes)
                return new AssetResolved(serve.RequestId, AssetServeStatus.TooLarge);
            return new AssetResolved(serve.RequestId, AssetServeStatus.Ok)
            {
                Bytes = file.AsMemory(DaemonDb.AssetHeaderBytes),
                Filename = row.Filename,
            };
        }
        catch (AssetMissingException)
        {
            return new AssetResolved(serve.RequestId, AssetServeStatus.MissingFile);
        }
        catch (AssetPathUnsafeException)
        {
            return new AssetResolved(serve.RequestId, AssetServeStatus.UnsafePath);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return new AssetResolved(serve.RequestId, AssetServeStatus.Corrupt);
        }
    }

    private bool TryDelete(string sessionId, string assetId, DateTimeOffset at)
    {
        try
        {
            AssetFiles.AssertFlat(sessionId);
            AssetFiles.AssertFlat(assetId);
            store.Db.DeleteAsset(sessionId, assetId, at);
            AssetFiles.RemoveFileIfRegular(Path.Join(Root(), sessionId, assetId));
            return true;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return false;
        }
    }

    private void Prune(string sessionId, DateTimeOffset at)
    {
        store.Db.PruneSessionAssets(sessionId, at);
        if (AssetFiles.RootIfOwned(Root()) is { } root)
            AssetFiles.RemoveSessionDirectory(root, sessionId);
    }

    private void PruneQuietly(PruneSessionAssets prune)
    {
        try
        {
            Prune(prune.SessionId, prune.At);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            logger.Error($"asset cleanup for session {prune.SessionId} failed: {Describe(ex)}");
        }
    }

    private void Sweep(DateTimeOffset at)
    {
        if (!ownsRoot)
        {
            logger.Warn(SweepSkippedText);
            return;
        }
        try
        {
            if (AssetFiles.RootIfOwned(Root()) is not { } root)
                return;
            string[] names;
            try
            {
                names = Directory.GetFileSystemEntries(root);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                return;
            }
            foreach (var entry in names)
            {
                var name = Path.GetFileName(entry);
                if (AssetNames.IsUuidShaped(name) && AssetFiles.Lstat(entry) == EntryKind.Directory)
                    Prune(name, at);
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            logger.Error($"startup asset sweep failed: {Describe(ex)}");
        }
    }

    private AssetDirectoryAnswered SetDirectory(SetAssetDirectory set)
    {
        if (AssetDirectory.Invalid(set.Value) is { } reason)
            return new AssetDirectoryAnswered(set.SocketId, set.SessionId, null, reason);
        try
        {
            AssetDirectory.Save(configPath, set.Value);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return new AssetDirectoryAnswered(set.SocketId, set.SessionId, null, Describe(ex));
        }
        return new AssetDirectoryAnswered(set.SocketId, set.SessionId, set.Value, null);
    }

    private static string Describe(Exception ex) => ex.Message.ReplaceLineEndings(" ");
}
