using Dg.Hooks.Engine;

namespace Dg.Hooks.Defs.Text;

internal static class TextHooksRegistration
{
    public static IHook[] Create() => [new SpellingHook(), new FormatHook()];
}
