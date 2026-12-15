namespace Dg.Core.Files;

public sealed class DirectoryExistsException(string path) : IOException($"{path} already exists");
