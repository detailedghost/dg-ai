using Dg.Core.Paths;

namespace Dg.Phone.Cli;

public sealed record PhoneHome(DgPaths Paths, IReadOnlyDictionary<string, string?> Env);
