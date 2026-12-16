using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Sessions;

public sealed class FriendlyNamesTests
{
    private static IReadOnlyList<double> Fixed(double value) => [.. Enumerable.Repeat(value, 40)];

    private static string First => $"{FriendlyNames.Colors[0]}-{FriendlyNames.Animals[0]}";

    [Fact]
    public void Generate_JoinsAColorAndAnAnimalWithAHyphen()
    {
        Assert.Equal(First, FriendlyNames.Generate(new HashSet<string>(), Fixed(0)));
    }

    [Fact]
    public void Generate_DifferentDraws_PickDifferentWords()
    {
        Assert.NotEqual(FriendlyNames.Generate(new HashSet<string>(), Fixed(0)), FriendlyNames.Generate(new HashSet<string>(), Fixed(0.999)));
    }

    [Fact]
    public void Generate_NameAHeldBySomeoneElse_IsSkippedForTheNextDraws()
    {
        var taken = new HashSet<string> { First };
        double[] draws = [0, 0, 0.5, 0.5, .. Enumerable.Repeat(0.5, 36)];

        var name = FriendlyNames.Generate(taken, draws);

        Assert.DoesNotContain(name, taken);
        Assert.Equal($"{FriendlyNames.Colors[(int)(0.5 * FriendlyNames.Colors.Count)]}-{FriendlyNames.Animals[(int)(0.5 * FriendlyNames.Animals.Count)]}", name);
    }

    [Fact]
    public void Generate_EveryDrawCollides_AppendsTheFirstFreeNumberFromTwo()
    {
        Assert.Equal($"{First}-2", FriendlyNames.Generate(new HashSet<string> { First }, Fixed(0)));
    }

    [Fact]
    public void Generate_NumbersThatAreAlsoTaken_AreCountedPast()
    {
        var taken = new HashSet<string> { First, $"{First}-2" };

        Assert.Equal($"{First}-3", FriendlyNames.Generate(taken, Fixed(0)));
    }

    [Fact]
    public void Generate_TheTwentiethPairOfDraws_IsStillTried()
    {
        var taken = new HashSet<string> { First };
        double[] draws = [.. Enumerable.Repeat(0.0, 38), 0.5, 0.5];

        var name = FriendlyNames.Generate(taken, draws);

        Assert.Equal($"{FriendlyNames.Colors[(int)(0.5 * FriendlyNames.Colors.Count)]}-{FriendlyNames.Animals[(int)(0.5 * FriendlyNames.Animals.Count)]}", name);
    }

    [Fact]
    public void WordLists_AreLowercaseLettersOnly()
    {
        foreach (var word in FriendlyNames.Colors.Concat(FriendlyNames.Animals))
            Assert.Matches("^[a-z]+$", word);
    }

    [Fact]
    public void WordLists_HaveNoDuplicates()
    {
        Assert.Equal(FriendlyNames.Colors.Count, FriendlyNames.Colors.Distinct().Count());
        Assert.Equal(FriendlyNames.Animals.Count, FriendlyNames.Animals.Distinct().Count());
    }

    [Fact]
    public void WordLists_EqualTheBunLists()
    {
        var source = File.ReadAllText(RepoPaths.Combine("pkg", "dg-daemon", "src", "session", "friendly-names.ts"));
        foreach (var word in FriendlyNames.Colors.Concat(FriendlyNames.Animals))
            Assert.Contains($"\"{word}\"", source, StringComparison.Ordinal);
        Assert.Equal(48, FriendlyNames.Colors.Count);
        Assert.Equal(48, FriendlyNames.Animals.Count);
    }
}
