using Dg.Core.Abstractions;
using Dg.Phone.Listener;
using Microsoft.Extensions.DependencyInjection;

namespace Dg.Phone;

public static class PhoneServiceCollectionExtensions
{
    public static IServiceCollection AddPhone(this IServiceCollection services, string version)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentException.ThrowIfNullOrEmpty(version);
        services.AddSingleton<ICommand>(new PhoneListenCommand(version));
        return services;
    }
}
