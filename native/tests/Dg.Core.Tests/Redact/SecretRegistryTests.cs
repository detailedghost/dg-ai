using Dg.Core.Redact;

namespace Dg.Core.Tests.Redact;

public sealed class SecretRegistryTests
{
    private static RedactOptions Using(SecretRegistry registry) =>
        new() { Registry = registry, Environment = new Dictionary<string, string?>() };

    [Fact]
    public void Note_ValueOfEightCharacters_IsMaskedByRedactionText()
    {
        var registry = new SecretRegistry();
        registry.Note("exactly8");

        Assert.Equal("a [redacted] b", Redaction.Text("a exactly8 b", null, Using(registry)));
    }

    [Fact]
    public void Note_ValueShorterThanEight_IsIgnored()
    {
        var registry = new SecretRegistry();
        registry.Note("seven77");

        Assert.Equal("a seven77 b", Redaction.Text("a seven77 b", null, Using(registry)));
    }

    [Fact]
    public void Clear_AfterNote_StopsMasking()
    {
        var registry = new SecretRegistry();
        registry.Note("long-enough-secret");

        registry.Clear();

        Assert.Equal("a long-enough-secret b", Redaction.Text("a long-enough-secret b", null, Using(registry)));
    }

    [Fact]
    public void Note_SameValueTwice_StillMasksOnce()
    {
        var registry = new SecretRegistry();
        registry.Note("long-enough-secret");
        registry.Note("long-enough-secret");

        Assert.Equal("[redacted]", Redaction.Text("long-enough-secret", null, Using(registry)));
    }

    [Fact]
    public void Note_OneRegistry_DoesNotAffectAnother()
    {
        var first = new SecretRegistry();
        var second = new SecretRegistry();
        first.Note("long-enough-secret");

        Assert.Equal("long-enough-secret", Redaction.Text("long-enough-secret", null, Using(second)));
    }

    [Fact]
    public async Task Note_ManyThreads_AllValuesAreMasked()
    {
        var registry = new SecretRegistry();
        var values = Enumerable.Range(0, 200).Select(i => $"parallel-secret-{i:D4}").ToArray();

        await Task.WhenAll(values.Select(value => Task.Run(() => registry.Note(value))));

        foreach (var value in values)
            Assert.Equal("[redacted]", Redaction.Text(value, null, Using(registry)));
    }

    [Fact]
    public void Text_OptionsRegistry_AddsToTheDefaultRegistryInsteadOfReplacingIt()
    {
        var own = new SecretRegistry();
        own.Note("own-registry-secret");
        var shared = $"default-registry-secret-{Guid.NewGuid():N}";
        SecretRegistry.Default.Note(shared);

        var masked = Redaction.Text($"a own-registry-secret b {shared} c", null, Using(own));

        Assert.Equal("a [redacted] b [redacted] c", masked);
    }

    [Fact]
    public void Default_IsOneSharedInstance()
    {
        Assert.Same(SecretRegistry.Default, SecretRegistry.Default);
    }
}
