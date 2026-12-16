namespace Dg.Daemon.Wire;

public readonly record struct WireResult<T>
{
    private readonly T? _value;
    private readonly string? _error;

    private WireResult(T? value, string? error)
    {
        _value = value;
        _error = error;
    }

    public bool IsOk => _error is null;

    public T Value => _value!;

    public string? Error => _error;

    public static WireResult<T> Ok(T value) => new(value, null);

    public static WireResult<T> Fail(string error)
    {
        ArgumentNullException.ThrowIfNull(error);
        return new(default, error);
    }

    public override string ToString() => IsOk ? "Ok" : $"Fail({_error})";
}
