# Shell

**Lint:** `.shellcheckrc`, `.editorconfig`, and the project's lint task. Run `shellcheck <files>` (sh and bash only; for zsh, `zsh -n <file>`) and,
where the project uses it, `shfmt -d <files>`.

**Target:** the shebang decides. In `#!/bin/sh`, use POSIX only: no `[[ ]]`, arrays, `source` or `<(...)`. macOS ships bash 3.2, so check before you
use a bash 4 feature such as associative arrays. Do not change a shebang only to use a feature.

## Flow

```sh
#!/bin/sh
set -eu

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

[ "$#" -eq 1 ] || fail "usage: count-lines <dir>"
[ -d "$1" ] || fail "not a directory: $1"

for file in "$1"/*.txt; do
  [ -f "$file" ] || continue
  wc -l -- "$file"
done
```

- Check arguments and tools first, and exit with a message on stderr. The work comes last, with no nesting.
- `case` in place of a chain of `elif` on one value.
- Quote each expansion, and put `--` before a file name that can start with `-`. Use `printf`, `$(...)` and `command -v`.
- Put cleanup in a `trap`, so an early exit is safe.

**More than 4 arguments:** shell has no objects. Give a script named options, read with `getopts` or a `case` loop. Split a function that needs more.

**Data:** shell has no records. When a script needs structured data, use `jq`, or write it in the project's main language.

**Slice:** keep a script beside the feature it serves. Share a function file only when a second script needs it.
