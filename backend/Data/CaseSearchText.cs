using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore.Diagnostics;
using System.Data.Common;

namespace PayPlanner.Api.Data;

internal static class CaseSearchText
{
    internal const string SqliteFunctionName = "payplanner_case_search_lower";
    internal static DbConnectionInterceptor ConnectionInterceptor { get; } = new SqliteFunctionInterceptor();

    internal static string? Lower(string? value) => value?.ToLowerInvariant();

    // SQLite's built-in lower() only folds ASCII. Keep the cases search in SQL
    // so pagination, selection and export all use the same predicate.
    internal static void RegisterSqliteFunction(SqliteConnection connection)
        => connection.CreateFunction<string?, string?>(SqliteFunctionName, Lower, isDeterministic: true);

    private sealed class SqliteFunctionInterceptor : DbConnectionInterceptor
    {
        public override DbConnection ConnectionCreated(ConnectionCreatedEventData eventData, DbConnection result)
        {
            if (result is SqliteConnection connection)
            {
                RegisterSqliteFunction(connection);
            }
            return result;
        }
    }
}
