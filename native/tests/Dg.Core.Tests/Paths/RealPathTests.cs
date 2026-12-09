using Dg.Core.Paths;

namespace Dg.Core.Tests.Paths;

public sealed class RealPathTests : IDisposable
{
    private readonly string _root = RealPath.Resolve(Directory.CreateTempSubdirectory("dg-realpath-").FullName)!;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private string Make(string relative)
    {
        var path = Path.Combine(_root, relative.Replace('/', Path.DirectorySeparatorChar));
        Directory.CreateDirectory(path);
        return path;
    }

    private void Link(string relative, string target) =>
        Directory.CreateSymbolicLink(Path.Combine(_root, relative), target);

    [Fact]
    public void Resolve_PlainDirectory_ReturnsItself()
    {
        var dir = Make("a/b");

        Assert.Equal(dir, RealPath.Resolve(dir));
    }

    [Fact]
    public void Resolve_SymlinkedParent_ReturnsThePhysicalPath()
    {
        var real = Make("real/project");
        Link("alias", Path.Combine(_root, "real"));

        Assert.Equal(real, RealPath.Resolve(Path.Combine(_root, "alias", "project")));
    }

    [Fact]
    public void Resolve_LinkChainWithRelativeTargets_FollowsEveryHop()
    {
        var real = Make("deep/target");
        Link("one", "two");
        Link("two", "deep");

        Assert.Equal(real, RealPath.Resolve(Path.Combine(_root, "one", "target")));
    }

    [Fact]
    public void Resolve_LinkThatPointsThroughAnotherLink_ResolvesTheWholeTarget()
    {
        var real = Make("real/leaf");
        Link("outer", Path.Combine(_root, "real"));
        Link("inner", Path.Combine(_root, "outer", "leaf"));

        Assert.Equal(real, RealPath.Resolve(Path.Combine(_root, "inner")));
    }

    [Fact]
    public void Resolve_MissingPath_IsNull()
    {
        Assert.Null(RealPath.Resolve(Path.Combine(_root, "nope", "deeper")));
    }

    [Fact]
    public void Resolve_DanglingLink_IsNull()
    {
        Link("dangling", Path.Combine(_root, "gone"));

        Assert.Null(RealPath.Resolve(Path.Combine(_root, "dangling")));
    }

    [Theory]
    [InlineData("")]
    [InlineData("bad\0name")]
    public void Resolve_PathThatCannotBeRead_IsNullNotAnError(string path)
    {
        Assert.Null(RealPath.Resolve(path));
    }

    [Fact]
    public void Resolve_LinkLoop_IsNull()
    {
        Link("ping", "pong");
        Link("pong", "ping");

        Assert.Null(RealPath.Resolve(Path.Combine(_root, "ping")));
    }
}
