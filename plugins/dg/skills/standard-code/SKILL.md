---
name: standard-code
description: 'Coding standard for C#, JS/TS, Python, shell and SQL: apply when writing or reviewing code.'
---

# Coding Standard

Load **one** reference: the one for the language you edit now. Each stands alone. Load another only when you start to edit that language.

| Files | Load |
| --- | --- |
| `.cs` | [references/csharp.md](references/csharp.md) |
| `.ts` `.tsx` `.js` `.jsx` `.mjs` `.vue` `.svelte` | [references/js.md](references/js.md) |
| `.py` | [references/python.md](references/python.md) |
| `.sh` `.bash` `.zsh` | [references/shell.md](references/shell.md) |
| `.sql`, or SQL inside other code | [references/sql.md](references/sql.md) |
| other | none; the rules below are enough |

## Lint first

1. Find the project's lint and format config. It wins over this skill, and so do the project's written code rules.
2. Run the project's own lint command on the changed files, in check mode. Fix what it reports there; in a review, report it and edit nothing.
3. No config, or the tool is not installed: follow the reference, and say in your report that lint was not run.

Do not add a lint config, install a tool, or reformat code you did not change, unless the user asks.

## Rules for every language

1. **Return early.** Handle the bad or empty case first, then `return`, `throw` or `continue`. Avoid `else`. Keep it, or use a switch or pattern
   expression, when the branches are equal choices or when code after both must still run.
2. **Group by feature.** What changes together lives together in one slice. Code for one slice moves to a shared place when a second slice needs it. A
   general helper (dates, parsing, formatting) goes in the project's shared module; search there first.
3. **Use the newest feature the target supports.** Read the target version first. Never raise a target only to use a feature.
4. **Use light, immutable records for data.** Not a mutable class, not a loose map.

For tests, use `/dg:standard-test`.
