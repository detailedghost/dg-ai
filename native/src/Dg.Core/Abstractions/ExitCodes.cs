namespace Dg.Core.Abstractions;

public static class ExitCodes
{
    public const int NotNative = -1;

    public static int FromChild(int code) => code is >= 0 and <= 255 ? code : 1;
}
