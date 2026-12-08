namespace Dg.Phone.Keys;

public interface IKeySource
{
    ValueTask<LoadedKey?> LoadAsync(string id, CancellationToken cancellationToken);

    ValueTask<LoadedKeys> LoadAllAsync(CancellationToken cancellationToken);

    ValueTask<LoadedKey?> LoadNumberKeyAsync(CancellationToken cancellationToken);
}
