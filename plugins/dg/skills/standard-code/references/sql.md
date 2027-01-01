# SQL

**Lint:** `.sqlfluff`, or `[tool.sqlfluff]` in `pyproject.toml`. The config nearest to the file wins over its parents. Run `sqlfluff lint <files>`
from the project root. A `dbt` project can also use `sqlfmt`; its output wins. `sqlfluff` does not read SQL inside C#, TypeScript or Python: use the
project's own check for it, or lint a copy of the query with the same dialect.

- Read `exclude_rules`. When it turns off the style rules, a pass only shows that the SQL parses. Then match the file, and use the rules below for
  what is left.
- Do not run `sqlfluff fix` on lines you did not change.
- Never edit a versioned migration that already ran. Add a new one.

**Target:** read `dialect` in the config, then the engine version.

## Fallback style

Use this only for what the config and the existing SQL of the project leave open.

| Item | Rule |
| --- | --- |
| Keywords, functions | upper case |
| Names of tables, columns, CTEs, aliases | `snake_case`, lower case, unquoted |
| Quoted names | keep the quotes and the exact case |
| Indent | spaces: 2 for Snowflake, 4 for PostgreSQL |
| Line length | 120 |
| Commas | at the end of the line |
| `AND`, `OR`, operators | at the start of the line |
| Select list | one column per line when there is more than one |
| Aliases | always `AS` (Oracle: columns only, not tables); a name with meaning, not `a` or `t1` |
| Joins | write `INNER JOIN` or `LEFT JOIN`, not `JOIN`; earlier table first in `ON` |
| `GROUP BY`, `ORDER BY` | names or numbers, not a mix |

```sql
WITH paid_orders AS (
  SELECT
    customer_id,
    COUNT(*) AS order_count
  FROM orders
  WHERE
    status = 'paid'
    AND total > 0
  GROUP BY customer_id
)

SELECT
  customers.id,
  COALESCE(paid_orders.order_count, 0) AS order_count
FROM customers
LEFT JOIN paid_orders
  ON customers.id = paid_orders.customer_id;
```

## Structure

- Filter early: one CTE per step, in place of nested subqueries. Name it for what it holds.
- List the columns. No `SELECT *` in saved code.
- Use the newest syntax that the engine supports, such as `QUALIFY` in Snowflake. Check the engine's docs first; PostgreSQL and Snowflake differ.
- The limit of 4 parameters does not apply to SQL: keep plain scalar parameters in a function or procedure, and call it with named
  arguments where the engine allows them for that kind of routine.
- Bind values as parameters. Never join them into the SQL text.

**Slice:** keep a query beside the feature that uses it. Make a shared view only when a second feature needs it.

To run a query on PostgreSQL or Snowflake, use `/dg:db`. For schema design and query plans, use the `dg:dba` agent.
