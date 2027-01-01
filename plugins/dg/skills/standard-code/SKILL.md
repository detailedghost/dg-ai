---
name: standard-code
description: 'Coding standard for C#, JS/TS, Python, shell and SQL: apply when writing or reviewing code.'
---

# Coding Standard

Load **one** reference: the one for the language you edit now. Each stands alone. Load another only when you start to edit that language.

| Files | Load |
| --- | --- |
| `.cs` | [references/csharp.md](references/csharp.md) |
| `.ts` `.tsx` `.mts` `.cts` `.js` `.jsx` `.mjs` `.cjs` `.vue` `.svelte` | [references/js.md](references/js.md) |
| `.py` | [references/python.md](references/python.md) |
| `.sh` `.bash` `.zsh`, or a shell shebang | [references/shell.md](references/shell.md) |
| `.sql`, or SQL inside other code | [references/sql.md](references/sql.md) |
| other | none; the rules below are enough |

## The project comes first

Follow the first one that answers the question: the project's lint and format config, its written code rules, the style of the code that is already
there, then this skill. Do not restyle or move old code to match this skill, unless the user asks.

1. Find the project's lint and format config.
2. Run the project's own lint command on the changed files, in check mode. Fix only what your change caused. In a
   review, report only what the change caused, and edit nothing.
3. No config, or the tool is not installed: match the code around your change, then the reference, and say in your report that lint was not run.

Do not add a lint config, install a tool, or reformat code you did not change, unless the user asks.

## Rules for every language

1. **Return early.** Handle the bad or empty case first, then `return`, `throw` or `continue`. Avoid `else`. Keep it, or use a switch or pattern
   expression, when the branches are equal choices or when code after both must still run.
2. **Group by feature.** We prefer feature slices, above all for work with AI: an agent reads one folder, not the whole project, and two agents can work
   on two slices at once. What changes together lives together in one slice. Code for one slice moves to a shared place when a second slice needs it. A
   general helper (dates, parsing, formatting) goes in the project's shared module; search there first.
3. **Use the newest feature the target supports.** Read the target version first. Never raise a target only to use a feature.
4. **Use light, immutable records for data.** Not a mutable class, not a loose map.
5. **Take at most 4 parameters.** With 5 or more, pass one object, in the cheapest type the language has for it; the reference names it. The fields of
   that type do not count, and neither does a signature that a framework or interface sets.

For tests, use `/dg:standard-test`.
