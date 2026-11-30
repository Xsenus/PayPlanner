param(
    [Parameter(Mandatory)][ValidateSet('start', 'snapshot')][string]$Phase
)

$ErrorActionPreference = 'Stop'
$profile = $env:PG_BENCHMARK_PROFILE
if (!$IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$env:PGDATA -or !$env:PGBIN -or
    $profile -cnotin @('baseline', 'tuned')) {
    throw 'Expected a disposable Windows benchmark runner and named PostgreSQL profile.'
}
if ($Phase -eq 'start') {
    if ((Get-Service -Name 'postgresql-x64-17').Status -ne 'Stopped') {
        throw 'Expected a stopped benchmark PostgreSQL service.'
    }
    if ($profile -eq 'tuned') {
        Add-Content -LiteralPath (Join-Path $env:PGDATA 'postgresql.conf') -Value @(
            '', "# CI benchmark profile", 'wal_compression = lz4', 'max_wal_size = 4GB'
        )
    }
    & (Join-Path $PSScriptRoot 'start-postgres.ps1') (Join-Path $PSScriptRoot '../verify-xsenus-runner.mjs')
}

$connection = [Data.Common.DbConnectionStringBuilder]::new()
$connection.set_ConnectionString($env:PAYPLANNER_TEST_POSTGRES)
if ($connection['Host'] -ne '127.0.0.1' -or $connection['Port'] -ne '5433' -or
    $connection['Database'] -ne 'postgres' -or $connection['Username'] -ne 'payplanner_ci') {
    throw 'Unexpected benchmark PostgreSQL connection.'
}

$query = @'
SELECT json_build_object(
    'version', current_setting('server_version'),
    'fsync', current_setting('fsync'),
    'fullPageWrites', current_setting('full_page_writes'),
    'synchronousCommit', current_setting('synchronous_commit'),
    'walLevel', current_setting('wal_level'),
    'walCompression', current_setting('wal_compression'),
    'maxWalSize', current_setting('max_wal_size'),
    'wal', (SELECT row_to_json(w) FROM pg_stat_wal w),
    'checkpointer', (SELECT row_to_json(c) FROM pg_stat_checkpointer c),
    'remainingTestDatabases', (SELECT count(*) FROM pg_database WHERE datname NOT IN ('postgres','template0','template1'))
);
'@
$psql = Join-Path $env:PGBIN 'psql.exe'
$env:PGPASSWORD = [string]$connection['Password']
try {
    $output = & $psql -X -w -qAt -h 127.0.0.1 -p 5433 -U payplanner_ci -d postgres -v ON_ERROR_STOP=1 -c $query
    if ($LASTEXITCODE -ne 0) { throw 'Could not record benchmark PostgreSQL settings.' }
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
$point = $output | ConvertFrom-Json
$expectedCompression = if ($profile -eq 'tuned') { 'lz4' } else { 'off' }
$expectedWalSize = if ($profile -eq 'tuned') { '4GB' } else { '1GB' }
if ($point.fsync -ne 'on' -or $point.fullPageWrites -ne 'on' -or $point.synchronousCommit -ne 'on' -or
    $point.walLevel -ne 'replica' -or $point.walCompression -ne $expectedCompression -or
    $point.maxWalSize -ne $expectedWalSize) {
    throw 'Effective PostgreSQL settings differ from the benchmark profile.'
}
$point | Add-Member -NotePropertyName imageVersion -NotePropertyValue $env:ImageVersion
$point | Add-Member -NotePropertyName profile -NotePropertyValue $profile
$point | Add-Member -NotePropertyName measuredUtc -NotePropertyValue ([DateTime]::UtcNow.ToString('o'))
if ($Phase -eq 'start') {
    $point | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath 'postgres-before.json' -Encoding utf8
} else {
    $directory = Join-Path 'test-results' "shard-$env:SHARD"
    if (!(Test-Path -LiteralPath $directory -PathType Container)) { throw 'No native result directory.' }
    Copy-Item -LiteralPath 'postgres-before.json' -Destination $directory
    $point | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $directory 'postgres-after.json') -Encoding utf8
}
