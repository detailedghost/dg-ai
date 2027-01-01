# JavaScript and TypeScript

**Lint:** `biome.json`, `eslint.config.*`, `.oxlintrc.json`, `.prettierrc*`, `.editorconfig`, and the `lint` script in `package.json`. Read that
script first: when it writes files (`--fix`, `--write`), run its check form. Then run the type check.

**Target:** read `target`, `lib` and `strict` in `tsconfig.json`, and `engines`, `typescript` and the framework version in `package.json`. TypeScript
does not add missing runtime APIs.

| From | Prefer |
| --- | --- |
| TS 4.9 | `satisfies` in place of `as` |
| TS 5.0 | `const` type parameters |
| TS 5.2 | `using` for cleanup, if `Symbol.dispose` exists and the runtime parses `using` or the build transforms it |
| TS 5.5 | `filter` narrows `undefined` with no hand-written type guard |

Also `for...of`, `?.`, `??`, `import type`, numeric separators, and native elements such as `<dialog>`.

## Data types

- A plain `type` alias with `readonly` fields and `readonly T[]` lists.
- A union of string literals for a state, and a discriminated union when each state has its own data. No `enum`, no group of booleans.
- Derive types: `Result["status"]`, `typeof`, `satisfies`. No `any`.
- Data from outside: parse it at the edge. Where the project already has `zod`, write the schema and take the type from `z.infer`. Do not add `zod` for this.
- There is no struct. `readonly` is a compile-time check; it does not save memory. In a hot loop, do not copy an object with spread on each pass.

**More than 4 parameters:** take one object and destructure it in the signature. In TypeScript, give it a named `readonly` type; in plain JavaScript, a
JSDoc `@typedef` where the project uses JSDoc. The object is short-lived, so it is cheap.
In a hot loop, build it once outside the loop when no field changes, or keep the fields that change as parameters.

## Flow

One condition per line, each with its own return. In a callback that branches on a status, use `if` blocks that return, in sequence.

```ts
type Load =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly names: readonly string[] };

export function summarize(load: Load): string {
  if (load.status === "loading") return "Loading";
  if (load.status === "error") return load.message;
  if (load.names.length === 0) return "Empty";

  return load.names.join(", ");
}
```

Use a `switch` with a `never` check in `default` when a new union member must break the build.

## Functions and components

- `function` declarations for components and exports. `const onSave = () => {}` for small handlers inside.
- Give a hook a named return type.
- A component returns early for loading, then error, then empty. The main markup comes last. React hooks go above the first return.
- Two lines, `{isOpen && <Panel />}` and `{!isOpen && <Summary />}`, in place of one large ternary. Keep the ternary when both sides render the same
  component and its state must stay. Test a boolean, not a number: `0 &&` renders `0`.
- Map an array to markup in place of repeated markup. Use a stable key from the data.

**Slice:** one folder per feature, with the component beside its hook: `search/SearchBox.tsx`, `search/useSearch.ts`. The route file only connects them.
