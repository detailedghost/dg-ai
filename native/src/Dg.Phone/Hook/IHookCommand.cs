namespace Dg.Phone.Hook;

public interface IHookCommand
{
    ValueTask<bool> RunAsync(HookTarget target, string stdin);
}
