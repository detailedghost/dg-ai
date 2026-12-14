namespace Dg.Core.Daemon;

public static class ErrorText
{
    public static string Describe(Exception error)
    {
        ArgumentNullException.ThrowIfNull(error);
        return error.Message;
    }
}
