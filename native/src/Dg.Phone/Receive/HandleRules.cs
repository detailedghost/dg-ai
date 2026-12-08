namespace Dg.Phone.Receive;

internal static class HandleRules
{
    public const int MaxLength = 32;

    public static bool IsHandle(string? value)
    {
        if (value is null || value.Length is 0 or > MaxLength)
            return false;
        if (!IsAlphanumeric(value[0]))
            return false;
        for (var i = 1; i < value.Length; i++)
        {
            if (!IsAlphanumeric(value[i]) && value[i] != '-')
                return false;
        }
        return true;
    }

    public static bool IsHex64(string? value)
    {
        if (value is null || value.Length != 64)
            return false;
        foreach (var c in value)
        {
            if (!(c is >= '0' and <= '9' or >= 'a' and <= 'f'))
                return false;
        }
        return true;
    }

    private static bool IsAlphanumeric(char c) => c is >= 'a' and <= 'z' or >= '0' and <= '9';
}
