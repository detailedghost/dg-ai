using System.Collections;
using System.Diagnostics.CodeAnalysis;
using System.Reflection;
using Dg.Core.Credentials;

namespace Dg.Daemon.Tests.Rig;

public static class StructuralComparer
{
    public static bool AreEqual(object? left, object? right)
    {
        if (ReferenceEquals(left, right))
            return true;
        if (left is null || right is null)
            return false;
        if (left is Secret leftSecret)
            return right is Secret rightSecret && leftSecret.FixedTimeEquals(rightSecret);
        if (left is ReadOnlyMemory<byte> leftBytes)
            return right is ReadOnlyMemory<byte> rightBytes && leftBytes.Span.SequenceEqual(rightBytes.Span);
        if (left is string || left.GetType().IsPrimitive || left.GetType().IsEnum || left is decimal or TimeSpan)
            return left.Equals(right);
        if (left is DateTimeOffset || left is DateTime || left is Guid)
            return left.Equals(right);
        if (left.GetType() != right.GetType())
            return false;
        if (left is IDictionary || IsReadOnlyDictionary(left.GetType()))
            return Pairs(left, right);
        if (left is IEnumerable leftItems)
            return Items(leftItems, (IEnumerable)right);
        return Members(left, right);
    }

    [UnconditionalSuppressMessage("Trimming", "IL2070", Justification = "The test rig runs untrimmed.")]
    private static bool IsReadOnlyDictionary(Type type) =>
        type.GetInterfaces().Any(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IReadOnlyDictionary<,>));

    private static bool Items(IEnumerable left, IEnumerable right)
    {
        var l = left.GetEnumerator();
        var r = right.GetEnumerator();
        while (true)
        {
            var hasLeft = l.MoveNext();
            var hasRight = r.MoveNext();
            if (hasLeft != hasRight)
                return false;
            if (!hasLeft)
                return true;
            if (!AreEqual(l.Current, r.Current))
                return false;
        }
    }

    private static bool Pairs(object left, object right)
    {
        var l = ((IEnumerable)left).GetEnumerator();
        var r = ((IEnumerable)right).GetEnumerator();
        while (true)
        {
            var hasLeft = l.MoveNext();
            var hasRight = r.MoveNext();
            if (hasLeft != hasRight)
                return false;
            if (!hasLeft)
                return true;
            if (!Members(l.Current!, r.Current!))
                return false;
        }
    }

    [UnconditionalSuppressMessage("Trimming", "IL2075", Justification = "The test rig runs untrimmed.")]
    private static bool Members(object left, object right)
    {
        foreach (var property in left.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            if (property.GetIndexParameters().Length > 0 || property.Name == "EqualityContract")
                continue;
            if (!AreEqual(property.GetValue(left), property.GetValue(right)))
                return false;
        }
        return true;
    }
}
