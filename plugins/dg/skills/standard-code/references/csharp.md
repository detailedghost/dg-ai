# C# code

**Lint:** `.editorconfig`, `Directory.Build.props`, analyzers, `.csharpierrc`, `.config/dotnet-tools.json`. With `csharpier` 1.x:
`dotnet csharpier check <paths>`; else `dotnet format --verify-no-changes --include <paths>`. Then build: analyzers report there.

**Target:** read `TargetFramework` and `LangVersion` in the `.csproj` or `Directory.Build.props`, and the SDK in `global.json`. Defaults:
.NET 8 is C# 12, .NET 9 is C# 13, .NET 10 is C# 14.

| From | Prefer |
| --- | --- |
| C# 8 | switch expressions |
| C# 9 | records, `init`, `is not null`, relational patterns |
| C# 10 | `record struct`, file-scoped namespaces |
| C# 11 | `required`, raw string literals, list patterns |
| C# 12 | primary constructors, collection expressions `[]` |
| C# 13 | `params` with spans and collections |
| C# 14 | `field`, extension members, null-conditional assignment |

## Data types

| Type | Use for | Cost |
| --- | --- | --- |
| `readonly record struct` | one small, short-lived value, about 16 bytes or less: an ID, a range, a money amount | no heap object of its own; copied on each pass |
| `sealed record` | larger data, or data that many places share: request bodies, options, results | one heap object; only a reference is copied |
| `sealed class` | behavior, services, identity | |

A struct is the wrong choice when it:

- is large: each pass copies every field
- is often used as `object` or through an interface: each cast boxes it on the heap
- is mutable: a change can land on a copy. A plain positional `record struct` has setters, so write `readonly`
- is not valid when all fields are zero: `default` skips your constructor
- needs inheritance

Expose lists as `IReadOnlyList<T>`. It is only a read-only view, so copy a list that the caller can still change: `[.. items]` (C# 12). Change data
with `with`.

**More than 4 parameters:** pass one type.

- `readonly record struct` passed with `in`, when the call is synchronous, nothing stores the value, and `default` is
  valid: no heap object, and no copy at any size.
- `sealed record` when the method is `async` or an iterator (neither allows `in`), or when the value is stored, captured or not valid as
  `default`: one heap object, then only a reference moves.
- C# 7.2 to 9: a `readonly struct` in place of the record struct. Below C# 9: a sealed class with get-only properties in place of the record.
- Services that a container injects, and a `CancellationToken`, stay as parameters and do not count.

## Flow

```csharp
public readonly record struct Money(decimal Amount);

public sealed record Order(Guid Id, Money Total, bool IsPaid);

public static class OrderText
{
    public static string Describe(Order? order)
    {
        if (order is null)
            return "missing";

        if (order.IsPaid)
            return "paid";

        return order.Total.Amount switch
        {
            0 => "free",
            < 100 => "small",
            _ => "large",
        };
    }
}
```

- `continue` in loops in place of a nested `if`.
- A switch expression when each case gives a value.
- Seal a class unless it is made for inheritance. Pass the `CancellationToken` to each async call.

**Slice:** one folder per feature with its endpoint or command, handler, records and data access. Not `Models/`, `Services/` and `Helpers/` across
features.
