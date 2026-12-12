import ast
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

evidence_dir = Path(sys.argv[1])
scripts = Path(__file__).resolve().parent
proof_path = scripts / "deploy-db-proof.py"
proof_spec = importlib.util.spec_from_file_location("deploy_db_proof", proof_path)
proof = importlib.util.module_from_spec(proof_spec)
proof_spec.loader.exec_module(proof)
baseline = json.loads((scripts / "deployment-baseline-1.14.972-installed.json").read_text(encoding="utf-8"))

psql = [
    "docker", "exec", "-i", os.environ["SCHEMA_POSTGRES_CONTAINER"], "psql",
    "-U", "postgres", "-d", "payplanner", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1",
]


def query(sql):
    result = subprocess.run(psql, input=sql, text=True, capture_output=True, check=True)
    return [json.loads(line) for line in result.stdout.splitlines() if line.strip()]


def apply(root):
    connection = os.environ['PAYPLANNER_PG_MIGRATIONS_CONNECTION']
    assert connection.startswith('Host=127.0.0.1;Port=') and ';Database=payplanner;' in connection
    subprocess.run([
        "dotnet", "ef", "database", "update", "--context", "PostgreSqlPaymentContext",
        "--project", "backend/PayPlanner.Api.Migrations/PayPlanner.Api.Migrations.csproj",
        "--startup-project", "backend/PayPlanner.Api.csproj", "--no-build", "--configuration", "Release",
    ], check=True, cwd=root)


def measure():
    # Reuse the production schema queries without accessing production.
    program = ast.parse(proof_path.read_text(encoding="utf-8"))
    main = next(node for node in program.body if isinstance(node, ast.FunctionDef) and node.name == "main")
    results = {"schemaObjects": {}}
    for statement in main.body:
        if not isinstance(statement, ast.Assign) or len(statement.targets) != 1:
            continue
        target = statement.targets[0]
        if isinstance(target, ast.Name) and target.id in ("schema_columns", "migration_rows"):
            key = {"schema_columns": "schemaColumns", "migration_rows": "migrationRows"}[target.id]
            results[key] = query(ast.literal_eval(statement.value.args[0]))
        elif isinstance(target, ast.Subscript) and isinstance(target.value, ast.Name) and target.value.id == "schema_objects":
            results["schemaObjects"][ast.literal_eval(target.slice)] = query(ast.literal_eval(statement.value.args[0]))
    assert set(results["schemaObjects"]) == {
        "relations", "constraints", "indexes", "triggers", "routines", "sequences", "policies", "types",
    }
    return results


server_version = query("SELECT to_json(current_setting('server_version_num'));")[0]
assert server_version == "180006"
apply(Path(os.environ["SCHEMA_INSTALLED"]))
before = measure()
assert [row["MigrationId"] for row in before["migrationRows"]] == baseline["expectedBaselineMigrations"]
assert len(before["migrationRows"]) == 267
apply(scripts.parent)
after = measure()
assert len(after["migrationRows"]) == 273
apply(scripts.parent)
assert measure() == after, "Repeated migration must be a no-op"
delta = {
    "columns": proof.exact_delta(before["schemaColumns"], after["schemaColumns"]),
    "migrations": proof.exact_delta(before["migrationRows"], after["migrationRows"]),
}
for category in before["schemaObjects"]:
    delta[category] = proof.exact_delta(before["schemaObjects"][category], after["schemaObjects"][category])
owners = [x["owner"] for x in before["schemaObjects"]["relations"] if x["name"] == "__EFMigrationsHistory"]
assert len(owners) == 1
for category, change in delta.items():
    if category == "triggers":
        change["added"] = [proof.stable_added_trigger(row) for row in change["added"]]
    for row in change["added"]:
        if "owner" in row:
            assert row["owner"] == owners[0]
            row["owner"] = "__migration_owner__"
    change["added"].sort(key=proof.canonical)
assert not delta["migrations"]["removed"]
migration_ids = [row["MigrationId"] for row in delta["migrations"]["added"]]
assert migration_ids == [
    "20261202093137_AddSignatureSnapshotAttemptIndexPostgreSql",
    "20261202173010_AddTaskDeletionSmsIntentsPostgreSql",
    "20261202174510_AddCaseYandexFolderBindingsPostgreSql",
    "20261212024300_AddManualCaseJournalsPostgreSql",
    "20261212093228_AddTerminationRefundDetailsRequestsPostgreSql",
    "20261212095432_AddChatMessageCaseAtPublicationPostgreSql",
]
assert all(not change["removed"] for change in delta.values()), "Upgrade must be additive"
delta_sha = hashlib.sha256(proof.canonical(delta).encode()).hexdigest()
proof.compare_payment_attempt_schema(before, after, delta_sha)
summary = {
    "postgresVersion": server_version,
    "revision": os.environ["GITHUB_SHA"],
    "previousRevision": baseline["previousRevision"],
    "migrationVersions": delta["migrations"]["added"],
    "beforeMigrationCount": len(before["migrationRows"]),
    "afterMigrationCount": len(after["migrationRows"]),
    "deltaSha256": delta_sha,
    "migrationIds": migration_ids,
    "changes": {key: {operation: len(rows) for operation, rows in change.items()} for key, change in delta.items()},
}
(evidence_dir / "schema-delta.json").write_text(json.dumps(delta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
(evidence_dir / "qualification.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
print(json.dumps(summary, indent=2))
