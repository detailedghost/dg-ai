using Microsoft.Data.Sqlite;

namespace Dg.Phone.Store.Schema;

internal abstract record ASchemaOutcome;

internal sealed record Migrated(SqliteConnection Connection, long From, int StepsRun)
    : ASchemaOutcome;

internal sealed record NewerSchema(long Found) : ASchemaOutcome
{
    public string Message =>
        $"database schema user_version {Found} is newer than this binary's supported version {PhoneSchema.Latest} — refusing to open a database written by a newer build";
}
