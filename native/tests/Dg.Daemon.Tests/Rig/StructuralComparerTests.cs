namespace Dg.Daemon.Tests.Rig;

public sealed class StructuralComparerTests
{
    private sealed record Holder(string Name, IReadOnlyList<int> Items, IReadOnlyDictionary<string, int> Map);

    private static Holder Make(string name = "a", int[]? items = null, int value = 1) =>
        new(name, items ?? [1, 2, 3], new Dictionary<string, int> { ["k"] = value });

    [Fact]
    public void AreEqual_SameValuesInSeparateCollections_ReturnsTrue()
    {
        Assert.True(StructuralComparer.AreEqual(Make(), Make()));
    }

    [Fact]
    public void AreEqual_ListsDifferInOrder_ReturnsFalse()
    {
        Assert.False(StructuralComparer.AreEqual(Make(items: [1, 2, 3]), Make(items: [3, 2, 1])));
    }

    [Fact]
    public void AreEqual_ListsDifferInLength_ReturnsFalse()
    {
        Assert.False(StructuralComparer.AreEqual(Make(items: [1, 2]), Make(items: [1, 2, 3])));
    }

    [Fact]
    public void AreEqual_DictionaryValuesDiffer_ReturnsFalse()
    {
        Assert.False(StructuralComparer.AreEqual(Make(value: 1), Make(value: 2)));
    }

    [Fact]
    public void AreEqual_ScalarMemberDiffers_ReturnsFalse()
    {
        Assert.False(StructuralComparer.AreEqual(Make("a"), Make("b")));
    }

    [Fact]
    public void AreEqual_EffectListsOfRecords_ComparesElementByElement()
    {
        IReadOnlyList<IDaemonEffect> left = [new StartTimer("a", TimeSpan.FromSeconds(1)), new CancelTimer("b")];
        IReadOnlyList<IDaemonEffect> same = [new StartTimer("a", TimeSpan.FromSeconds(1)), new CancelTimer("b")];
        IReadOnlyList<IDaemonEffect> swapped = [new CancelTimer("b"), new StartTimer("a", TimeSpan.FromSeconds(1))];

        Assert.True(StructuralComparer.AreEqual(left, same));
        Assert.False(StructuralComparer.AreEqual(left, swapped));
    }

    private sealed record Guarded(Dg.Core.Credentials.Secret Token);

    [Fact]
    public void AreEqual_SecretsWithTheSameValueInSeparateInstances_ReturnsTrue()
    {
        Assert.True(StructuralComparer.AreEqual(new Guarded(new("t0ken")), new Guarded(new("t0ken"))));
    }

    [Fact]
    public void AreEqual_SecretsWithDifferentValues_ReturnsFalse()
    {
        Assert.False(StructuralComparer.AreEqual(new Guarded(new("t0ken")), new Guarded(new("t0kez"))));
    }

    [Fact]
    public void AreEqual_SecretsOfDifferentLength_ReturnsFalse()
    {
        Assert.False(StructuralComparer.AreEqual(new Guarded(new("t0ken")), new Guarded(new("t0ken2"))));
    }

    [Fact]
    public void AreEqual_SecretAgainstAString_ReturnsFalse()
    {
        Assert.False(StructuralComparer.AreEqual(new Dg.Core.Credentials.Secret("t0ken"), "t0ken"));
    }

    [Fact]
    public void AreEqual_BodyBytesWithTheSameContentInSeparateBuffers_ReturnsTrueAndDifferentContentFalse()
    {
        Assert.True(StructuralComparer.AreEqual(HttpBodyRead.Bytes(1, new byte[] { 1, 2 }), HttpBodyRead.Bytes(1, new byte[] { 1, 2 })));
        Assert.False(StructuralComparer.AreEqual(HttpBodyRead.Bytes(1, new byte[] { 1, 2 }), HttpBodyRead.Bytes(1, new byte[] { 1, 3 })));
    }
}
