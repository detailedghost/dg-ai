namespace Dg.Daemon.DgDb;

internal static class AgeTexts
{
    public const string Invalid = "age decrypt failed: the age data is not valid";
    public const string NoMatch = "age decrypt failed: the age identity does not match any recipient";
    public const string BadIdentity = "age decrypt failed: the age identity is not valid";
    public const string WrongLength = "the wrapped data key has the wrong length";
}
