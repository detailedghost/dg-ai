# Python

**Lint:** `[tool.ruff]` in `pyproject.toml`, `ruff.toml`, `.flake8`, `setup.cfg`, `.pre-commit-config.yaml`. With ruff: `ruff check --no-fix <paths>`
and `ruff format --check <paths>`. Then the project's type checker.

**Target:** read `requires-python` in `pyproject.toml`, `target-version` of ruff, or `.python-version`. The lowest supported version decides.

| From | Prefer |
| --- | --- |
| 3.10 | `match`, `X \| Y`, `dataclass` with `slots` and `kw_only` |
| 3.11 | `assert_never` |
| 3.12 | `type Name = ...`, `def first[T](...)` |

## Data types

- `@dataclass(frozen=True, slots=True)` for data inside the program, plus `kw_only=True` when it has more than a few fields. Below 3.10, only
  `frozen=True`.
- `slots=True` removes the per-object `__dict__`, so each object is smaller. It is still on the heap: Python has no struct value type.
- `frozen=True` is shallow. Use a tuple for a list field.
- Leave out `slots` when code adds attributes at run time, uses `cached_property`, calls `super()` with no arguments in a
  method (below 3.14), or passes arguments to a base class `__init_subclass__`. A weak
  reference needs `weakref_slot=True` (3.11).
- Keep the framework's own model type at its edge.

**More than 4 parameters:** take one `@dataclass(frozen=True, slots=True, kw_only=True)`; below 3.10, only `frozen=True`. In a hot loop, build it once
outside the loop when no field changes. `self` and `cls` do not count.

## Flow

```python
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Order:
    id: str
    total: int
    notes: tuple[str, ...] = ()


def describe(order: Order | None) -> str:
    if order is None:
        return "missing"
    if order.total == 0:
        return "free"

    return f"{order.id}: {order.total}"
```

- `continue` in loops in place of a nested `if`.
- `match` when you branch on the shape of data. For one or two conditions, `if` with a return is clearer.
- Use `with` for cleanup, so an early return is safe.

**Slice:** one package per feature with its routes, logic and data access. No project-wide `models.py` or `helpers.py` that every feature edits.
