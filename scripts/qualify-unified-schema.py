import contextlib
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import patch

evidence_dir = Path(sys.argv[1])
scripts = Path(__file__).resolve().parent
proof_path = scripts / "deploy-db-proof.py"
proof_spec = importlib.util.spec_from_file_location("deploy_db_proof", proof_path)
proof = importlib.util.module_from_spec(proof_spec)
proof_spec.loader.exec_module(proof)
baseline = json.loads((scripts / "deployment-baseline-1.14.978-installed.json").read_text(encoding="utf-8"))

psql = [
    "docker", "exec", "-i", os.environ["SCHEMA_POSTGRES_CONTAINER"], "psql",
    "-U", "postgres", "-d", "payplanner", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1",
]


def query(sql):
    result = subprocess.run(psql, input=sql, text=True, capture_output=True, check=True)
    return [json.loads(line) for line in result.stdout.splitlines() if line.strip()]


def apply(root, target=None):
    connection = os.environ['PAYPLANNER_PG_MIGRATIONS_CONNECTION']
    assert connection.startswith('Host=127.0.0.1;Port=') and ';Database=payplanner;' in connection
    subprocess.run([
        "dotnet", "ef", "database", "update", *([target] if target else []), "--context", "PostgreSqlPaymentContext",
        "--project", "backend/PayPlanner.Api.Migrations/PayPlanner.Api.Migrations.csproj",
        "--startup-project", "backend/PayPlanner.Api.csproj", "--no-build", "--configuration", "Release",
    ], check=True, cwd=root)


def measure(name, prior=None, source=baseline):
    # Exercise the same read-only projections as the installer. Route only
    # the fixed psql invocation to the isolated PostgreSQL service.
    def run(command, **options):
        assert command[:5] == ["sudo", "-n", "-u", "postgres", "psql"]
        assert command[-2:] == ["-d", "payplanner"]
        assert options["input"].startswith("BEGIN READ ONLY;")
        return subprocess.run(psql, **options)

    path = evidence_dir / (name + ".private.json")
    args = [str(proof_path), str(path)]
    if prior:
        args.append(str(evidence_dir / (prior + ".private.json")))
    with contextlib.ExitStack() as stack:
        stack.enter_context(patch.object(proof, "subprocess", SimpleNamespace(run=run)))
        stack.enter_context(patch.object(sys, "argv", args))
        stack.enter_context(patch.dict(os.environ, PAYPLANNER_DEPLOY_SOURCE_REVISION=source["previousRevision"],
                                      PAYPLANNER_DEPLOY_CORRECTIONS="1" if source["expectedMigration"] == proof.CORRECTION_MIGRATIONS else "0"))
        proof.main()
    result = proof.read_json(path)
    assert set(result["projectionColumns"]) == set(source["expectedProtectedTables"])
    assert set(result["schemaObjects"]) == {
        "relations", "constraints", "indexes", "triggers", "routines", "sequences", "policies", "types",
    }
    return result


def measured_delta(before, after):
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
    return delta, migration_ids


server_version = query("SELECT to_json(current_setting('server_version_num'));")[0]
assert server_version == "180006"
apply(Path(os.environ["SCHEMA_INSTALLED"]))
before = measure("before")
assert [row["MigrationId"] for row in before["migrationRows"]] == baseline["expectedBaselineMigrations"]
assert len(before["migrationRows"]) == 273
apply(scripts.parent, proof.SECURITY_CENTER_MIGRATION)
after = measure("after", "before")
assert len(after["migrationRows"]) == 274
# Once 1.14.979 is installed, the next release must also preserve existing session rows.
installed = proof.read_json(scripts / "deployment-baseline-1.14.979-installed.json")
assert proof.validate_candidate_plan(installed) == []
current = measure("installed", source=installed)
assert current["migrationRows"] == installed["expectedBaselineMigrationRows"]
proof.require_security_fingerprints(current)
protected = proof.installed_unified_tables(proof.reviewed_unified_delta(proof.reviewed_unified(proof.SECURITY_CENTER_MIGRATION)))
assert set(proof.SECURITY_CENTER_TABLES) <= set(protected)
assert "SessionId" in current["unifiedProjectionColumns"]["ObjectAuditEvents"]
# Releases without a migration must still cover every installed row and column.
for release in ("980", "981", "982", "982-881005871", "983", "983-fe10d3ced", "983-046ee33af", "983-9b91fa9ee", "984", "985", "986", "987", "988", "989", "990", "991", "992", "993", "994", "995", "996"):
    source = proof.read_json(scripts / f"deployment-baseline-1.14.{release}-installed.json")
    assert proof.validate_candidate_plan(source) == []
    assert source["expectedBaselineMigrationRows"] == installed["expectedBaselineMigrationRows"]
    snapshot = measure(f"installed-{release}", source=source)
    assert {k: v for k, v in snapshot.items() if k != "utc"} == {
        k: v for k, v in current.items() if k != "utc"
    }, f"Installed 1.14.{release} release changed the database proof scope"
apply(scripts.parent, proof.SECURITY_CENTER_MIGRATION)
unchanged = measure("unchanged", "installed", source=installed)
proof.require_security_fingerprints(unchanged)
proof.compare_unified_fingerprints(current, unchanged, protected)
for key in ("schemaColumns", "schemaObjects", "migrationRows", "controls", "fingerprints", "releaseRows", "releaseItems"):
    assert current[key] == unchanged[key], "Repeated update changed " + key
repeated = measure("repeated", "before")
assert {k: v for k, v in repeated.items() if k != "utc"} == {
    k: v for k, v in after.items() if k != "utc"
}, "Repeated migration must be a no-op"
delta, migration_ids = measured_delta(before, after)
assert migration_ids == ["20261214080905_AddSecurityCenterPostgreSql"]
proof.validate_security_delta(delta)
assert all(not change["removed"] for change in delta.values()), "Upgrade must be additive"
delta_sha = hashlib.sha256(proof.canonical(delta).encode()).hexdigest()
plan = proof.read_json(scripts / "deployment-baseline-security-center.json")
assert proof.validate_candidate_plan(plan) == migration_ids
review = proof.reviewed_unified(plan["expectedMigration"])
assert review["schemaDeltaSha256"] == delta_sha
proof.compare_payment_attempt_schema(before, after, review["schemaDeltaSha256"])
proof.require_security_fingerprints(before)
proof.require_security_fingerprints(after)
proof.compare_installed_act_annual_rows(before, after)
proof.compare_unified_rows(before, after, delta, True)
for key in ("fingerprints", "chatFingerprints", "supplementalFingerprints", "releaseRows", "releaseItems", "releaseSeen"):
    assert before[key] == after[key], "Unexpected mutation in " + key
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


# Exercise the installed 274-row history separately from the historical security rehearsal.
installed_996 = proof.read_json(scripts / 'deployment-baseline-1.14.996-installed.json')
source = proof.read_json(scripts / 'deployment-baseline-corrections.json')
for key in set(proof.BASELINE_KEYS) - {'expectedMigration', 'expectedReleaseCatalogSha256', 'expectedReleaseSeeds'}:
    assert source[key] == installed_996[key], 'Installed source changed: ' + key
assert source['expectedReleaseSeeds'][3:] == installed_996['expectedReleaseSeeds']
before = measure('corrections-before', source=source)
assert before['migrationRows'] == source['expectedBaselineMigrationRows']
assert len(before['migrationRows']) == 274
apply(scripts.parent)
after = measure('corrections-after', 'corrections-before', source)
apply(scripts.parent)
again = measure('corrections-repeat', 'corrections-before', source)
assert {k: v for k, v in again.items() if k != 'utc'} == {k: v for k, v in after.items() if k != 'utc'}
for key in ('fingerprints', 'chatFingerprints', 'supplementalFingerprints', 'releaseRows', 'releaseItems', 'releaseSeen'):
    assert before[key] == after[key], "Correction migration changed " + key
proof.require_security_fingerprints(before)
proof.require_security_fingerprints(after)
proof.compare_installed_act_annual_rows(before, after)
proof.compare_unified_fingerprints(before, after, proof.correction_existing_tables())
delta, migration_ids = measured_delta(before, after)

assert migration_ids == [
    '20261226111501_AddPaymentContractCorrectionsPostgreSql',
    '20261226133001_AddInvoiceServiceChangesPostgreSql',
    '20261227010001_AddPaymentServiceCorrectionsPostgreSql',
]
assert len(after['migrationRows']) == 277
assert all(not change['removed'] for change in delta.values()), 'Only additive migrations allowed'
assert set(proof.unified_new_tables(delta)) == {'InvoiceServiceChanges', 'PaymentContractCorrections', 'PaymentServiceCorrections'}
for table in proof.unified_new_tables(delta):
    assert query(f'SELECT to_json(count(*)) FROM public."{table}"') == [0]
delta_sha = hashlib.sha256(proof.canonical(delta).encode()).hexdigest()
summary = {
    'postgresVersion': server_version, 'revision': os.environ['GITHUB_SHA'],
    'previousRevision': source['previousRevision'], 'beforeMigrationCount': 274, 'afterMigrationCount': 277,
    'deltaSha256': delta_sha, 'migrationIds': migration_ids,
    'changes': {key: {operation: len(rows) for operation, rows in change.items()} for key, change in delta.items()},
}
(evidence_dir / 'corrections-delta.json').write_text(json.dumps(delta, ensure_ascii=False, indent=2) + "\n", encoding='utf-8')
(evidence_dir / 'corrections-qualification.json').write_text(json.dumps(summary, indent=2) + "\n", encoding='utf-8')
print(json.dumps(summary, indent=2))
assert proof.validate_candidate_plan(source) == migration_ids
review = proof.reviewed_unified(source['expectedMigration'])
assert delta == proof.reviewed_unified_delta(review), 'Unreviewed corrections schema'
proof.compare_payment_attempt_schema(before, after, review['schemaDeltaSha256'])
proof.compare_unified_rows(before, after, delta, True)
proof.compare_unified_rows(before, again, delta, True)


# An upgrade from 1.14.1000 must also protect existing, potentially non-empty
# correction rows. Capture a fresh installed baseline after the historical upgrade.
installed_1000 = proof.read_json(scripts / "deployment-baseline-1.14.1000-installed.json")
assert installed_1000["previousRevision"] == proof.CORRECTIONS_INSTALLED_REVISION
assert proof.validate_candidate_plan(installed_1000) == []
current = measure("corrections-installed", source=installed_1000)
assert current["migrationRows"] == installed_1000["expectedBaselineMigrationRows"] == after["migrationRows"]
assert current["controls"]["migrations"] == installed_1000["expectedBaselineMigrations"]
protected = proof.installed_unified_tables(delta)
assert set(proof.CORRECTION_TABLES) | {"ActLineItem"} <= set(protected)
assert set(current["unifiedProjectionColumns"]) == set(protected)
assert not current["unifiedNewColumnCounts"] and not current["unifiedNewTableCounts"]
apply(scripts.parent)
no_migration = measure("corrections-installed-repeat", "corrections-installed", installed_1000)
proof.require_security_fingerprints(current)
proof.require_security_fingerprints(no_migration)
proof.compare_unified_fingerprints(current, no_migration, protected)
assert no_migration["baselineSha256"] == proof.digest(evidence_dir / "corrections-installed.private.json")
assert {k: v for k, v in current.items() if k not in ("utc", "baselineSha256")} == {
    k: v for k, v in no_migration.items() if k not in ("utc", "baselineSha256")
}, "Repeat update changed the installed corrections schema or rows"
print(json.dumps({"installedMigrationCount": len(current["migrationRows"]), "protectedTables": len(protected)}))
