# PayPlanner Quality Gates

Run checks from the repository root. During development, select the tests that cover the changed behavior. Before a final handoff, PR or deploy, run the complete gates for the affected areas once the related changes are finished. A documentation-only change does not require application tests; an API contract change requires both frontend and backend gates. Mandatory full CI remains a release barrier.

## Select checks by impact

Use `node scripts/verification-scope.mjs --brief` for a compact plan or omit `--brief` for commands. The plan includes both paths of a rename. Uncertain and cross-layer changes expand coverage. Check behavior and dependencies as well. The plan grants no CI exemptions.

- For documentation alone inspect links, formatting, diff, documentation contracts and the surface index. For presentation changes run affected component tests, lint, types where relevant and visual checks at affected sizes.
- For state, events, validation, filtering, paging, API consumption or service logic run related unit, component or controller tests plus static checks or build for that area.
- For financial calculations, auth, protected data, permissions, contracts, persistence, imports/exports, integrations, jobs, concurrency, transaction handling, caching, dependencies or shared infrastructure, cover positive, denied, failure, boundary and regression paths immediately.
- At handoff and before publication complete the applicable frontend and/or backend gates. Cover both sides of an interaction or contract change. Avoid unrelated application suites. Include integration, browser, container and end-to-end checks for affected boundaries and when required by the release. For schema changes verify model consistency, clean creation and upgrade on an isolated disposable test database. Respect local infrastructure restrictions.
- For changed C# projects, including tests, run `dotnet format whitespace <project.csproj> --verify-no-changes --no-restore` and resolve all whitespace findings together. Keep full formatting and analyzer checks.

On constrained machines run one heavy task at a time. Use `npm run test:unit:serial`, one browser tab and measured heap limits. For a standalone .NET build use the serial settings from [the local runner](../scripts/run-backend-gate.mjs) in a dedicated shell. `-m:1` alone limits MSBuild projects. Set `$env:CompilerResponseFile = (Resolve-Path scripts/compiler-serial.rsp).Path` for Roslyn, `DOTNET_PROCESSOR_COUNT=1`, `DOTNET_gcServer=0` and `DOTNET_GCConserveMemory=9`. Keep `-p:UseSharedCompilation=false`. Check temporary disk space and paging. Keep all required resource guards. Record settings and results and stop only your own workload under pressure. Reuse passing evidence only for unchanged inputs.


## Targeted Development Loop

When PowerShell resolves `npm` to `npm.ps1`, quote the `'--'` separator as below to preserve script options. In Windows Command Prompt use `npm.cmd` with an unquoted separator. Check the echoed command before relying on the selected scope.

Install or restore dependencies when their inputs change (`npm ci`, `dotnet restore backend\PayPlanner.Api.sln`), not before every unchanged test repeat. Keep the same Release configuration and output location between backend build and test commands.

```powershell
# One existing frontend unit/component file.
npx vitest run src/utils/reportPeriod.test.ts --maxWorkers=1

# One or more exact integration files; omitted files are not a full integration gate.
npm run test:integration '--' src/components/Accounts/InstallmentPlanner.integration.test.tsx --reporter=verbose
npm run test:integration '--' --help
# Diagnose order or resource sensitivity without changing the file selection.
npm run test:integration '--' --serial

# Synthetic local backend only; isolate copied data before any launch (see README).
$env:BackgroundServices__Enabled = "false"
$env:Email__Enabled = "false"
dotnet test backend\PayPlanner.Api.Tests\PayPlanner.Api.Tests.csproj -c Release --filter "FullyQualifiedName~TaskBillingConcurrencyTests"
```

The integration runner accepts exact repository-relative filenames, including root-level Vite integration files, and the documented `--reporter` options. Unknown files, directories, globs and unsupported flags fail before Vitest starts. Without selectors, `npm run test:integration` discovers the full catalog. With at least four logical CPUs, 6 GiB free RAM and two selected files under `src/`, reviewed components use up to two isolated workers. The serial project runs separately after them. It includes the root Vite/Chromium tests and new suites until their shared resources have been reviewed in `vitest.integration.config.ts`. Other runs and `--serial` use one worker. Both modes retain the same setup, timeouts and reporters. `-t`/`--testNamePattern` is deliberately unsupported because a miss can produce an all-skipped run. A selected-file result must not be reported as the full integration gate.

After a successful build, an unchanged backend test repeat may add `--no-build --no-restore` with the same configuration/output. Rebuild when C# sources, generated inputs, configuration or dependencies change. A test filter alone does not prevent compilation; `--no-restore` does not mean `--no-build`. Do not reuse an old API binary for changed product code or publish it as a new revision. Build and scoped formatting can themselves take minutes; targeted testing does not promise a three-minute cycle for every backend change.

For local runs, place disposable file databases and fixture directories on a fast local SSD and check available space before launching. Set both `TEMP` and `TMP` before starting the test process; the synthetic writable backend passes them through its child-process environment allowlist. Large build artifacts and logs may use a separate location. Keep the original test timeouts and assertions unchanged; investigate disk latency/queues and memory pressure when an environment stall is suspected before changing application code or test budgets.

For local copies of production data, configuration flags alone are insufficient: follow [local email isolation](../README.md#локальная-почта-и-копия-бд), disable `notifications.email.enabled`, and sanitize SMTP settings, delivery queues and mail-producing jobs before launching the backend. Use disposable synthetic databases for destructive checks.

## Final Applicable Local Gates

### Durable local backend run

`node scripts/run-backend-gate.mjs --results E:/ProjectTemp/PayPlanner/<unique-run> --detach`
builds the Release candidate once, copies its runtime, discovers the exact four-part catalog,
runs cheap source guards, then verifies every shard and the five restored-browser cases.
Prepare restored NuGet assets, the dedicated existing PostgreSQL role, pinned browser CLI,
installed browser and environment variables listed below first. The command does not install
a database server, use the working database, or report frontend/format/security checks as done.

Use `--workers 1` to force sequential execution. `auto` admits up to two processes with
at least 8 GiB available memory and four processors, or up to four with 12 GiB and
eight processors. The coordinator checks resources again before starting more work;
already running tests finish normally if available memory falls. xUnit stays sequential
inside each testhost. The four outer parts run one at a time, so their concurrency budgets
cannot multiply. Ordinary testhosts have a 2 GiB managed heap limit; exclusive testhosts
retain 3 GiB. Admission reserves another 4 GiB for native processes, API children and
host headroom; this is not a strict memory ceiling for the complete process tree.
The build requires 8 GiB available memory.
The results volume must have at least 26 GiB free, including the 20 GiB safety reserve.
Redirect `TEMP` and `TMP` to a suitable SSD fixture directory before starting.
If the user explicitly chooses to continue under the current memory pressure, use
`--workers auto --allow-memory-pressure` on that invocation. This records available RAM
and bypasses only the minimum-free-memory preflight; GC limits, disk reserve, complete
test coverage and all qualification checks remain enforced. Timings under contention
must be identified as such. Auto uses one worker below the ordinary parallel thresholds;
the override does not reduce the 8/12 GiB thresholds or the native 1 GiB execution floor.
Use `--workers 1 --allow-memory-pressure` to keep the entire run sequential. Explicit
parallel counts cannot be combined with the pressure override.

The bounded execution plan separates short tests (`fast`), ordinary longer tests
(`heavy`), and browser/process/load-sensitive tests (`exclusive`). Exclusive batches
run alone and are included in the user-facing heavy suite. A checked-in timing baseline
provides scheduling estimates on a fresh checkout; `--timings <prior-run>/timings.json`
can supply newer qualified measurements. Estimates never authorize skipping tests.
Unreviewed new methods use the conservative serial lane until their resource use has
been reviewed. The bounded planner (profile 7) groups measured methods from a single
class and lane in the same shard and testhost to amortize class fixture setup.
Packs have at most 48 methods, 192 cases and an estimated 15 seconds of fast
or 120 seconds of other work. An oversized method stays intact. Small catalogs
fall back to separate methods to fill all partitions. Only the reviewed bank-scope,
financial and generated-document restart theories can split inside a shard. Each restart row
owns a loopback endpoint, process directory and SQLite or PostgreSQL clone.
Separate testhosts use exact method and escaped display-name filters. Names
equal ignoring case stay together. Exclusive work stays serial. Reconcile
all IDs and outcomes in the native results before comparing elapsed time.
Profiles 1–3 keep the financial method together. Profiles 1–4 keep generated
documents together. Profile 5 queues equal-weight PostgreSQL variants of the
generated-document method first so both workers share the slower restarts.
Profiles 6 and 7 distribute large correlated fixtures ahead of ordinary packs.
Profile 7 adds 25% of the exclusive work already assigned to the same class
on a shard when comparing placements. This temporary allowance preserves the
original time estimates, method boundaries, exclusive execution and older plans.
Compare the slowest shard and total runner time against real runs. Replaying
historical durations estimates placement only.

For a slow hosted run, compare the first attempt and retries separately. Inspect
`Report bounded execution diagnostics` in each backend shard (or run
`node scripts/report-backend-execution.mjs 0` with the downloaded shard under
`test-results/shard-0`). Each batch includes `elapsedMs` from native start/finish
and `observedTemplateSetup` counts and summed setup milliseconds from TRX.
Captured output can repeat on failures. Parallel durations overlap, so use the
last finishing job to measure elapsed time. Compare counts and exact identities
in the qualified manifest before attributing a speedup to scheduling.

```powershell
# Short development feedback, with an explicitly partial receipt.
npm run test:backend:fast '--' --results E:/ProjectTemp/PayPlanner/<unique-fast-run>
# Longer tests, including exclusive browser and process scenarios; also partial.
npm run test:backend:heavy '--' --results E:/ProjectTemp/PayPlanner/<unique-heavy-run>
# Complete backend gate, including the five additional restored-browser cases.
npm run test:backend:all '--' --results E:/ProjectTemp/PayPlanner/<unique-full-run>
```

Partial suites return `qualified: false` and `subsetPassed: true` only after verifying
their exact selected identities and native exits. They do not produce a full release
receipt. A full run requires the complete four-part union plus restored-browser.
Keep the same `--suite` on resume; a partial run cannot be resumed as a full gate.
Each part preserves its individual batch TRX files and execution resource telemetry.
Hosted CI has a separate matrix and browser job, described below.

Read `state.json`, `supervisor.log` and individual stage logs in the results directory.
Use `--prepare-only` to build, copy and fingerprint the candidate without starting tests;
continue with `--resume` without that flag. `prepared` is not a passed test gate.
On Windows the native supervisor owns its process tree through a Job Object, preserves
the child's exit code and terminates descendants when their owner exits. Heavy builds
use `UseSharedCompilation=false` so their memory limits apply to the actual compiler.
After an interruption, the same command with `--resume` reuses only successful parts
with identical source, dependency, runtime and environment fingerprints. It refuses to
reuse live child processes, changed inputs or incomplete/failed results, preserves earlier
attempts, and re-verifies the complete union and restored-browser TRX before qualification.
Do not delete a lock while its runner/children are alive. A changed candidate needs a new
results directory and its applicable final gate.

Known, reviewed documentation outside the test inputs can be excluded with repeatable
`--untested-doc docs/<exact-file>.md`. Unknown/new files remain inputs by default. Do not
exclude tested instructions, fixtures or coverage inventories. Committing identical bytes
does not invalidate evidence; changing an influencing input does. This local receipt is
not a successful GitHub CI or a deployment receipt.

For the development loop, `node scripts/verification-scope.mjs --help` explains area
selection; uncertain/shared changes expand the checks. Release CI remains a full barrier.
`npm run lint` and `npm run typecheck` reuse content-aware local caches;
`npm run typecheck:clean` is available for diagnosing the compiler cache.
`npm run typecheck` includes `npx tsc -p tsconfig.app.json --noEmit` and the
equivalent `tsconfig.node.json` check; both must succeed.

Frontend changes require the complete frontend unit set, lint, typecheck, encoding audit and production build. Include integrations, dates, surface, security and browser checks when the changed boundary or release workflow requires them. Run the commands below for the relevant area, not automatically after every small edit.

```powershell
npm run lint
npm run typecheck
npm run test:ci
npm run test:integration
npm run audit:dates:test
npm run audit:encoding
npm run audit:surface:test
npm run audit:surface
npm run build
```

Backend changes require the full test project in **Release**, relevant migration/integration gates, formatting and dependency checks. Prepare the required disposable PostgreSQL/browser environment before treating a local run as a complete release result:

```powershell
$env:BackgroundServices__Enabled = "false"
$env:Email__Enabled = "false"
dotnet restore backend\PayPlanner.Api.sln --force -p:PayPlannerReleaseAudit=true
dotnet format backend\PayPlanner.Api.sln --verify-no-changes --no-restore --verbosity minimal
dotnet list backend\PayPlanner.Api.sln package --vulnerable --include-transitive
dotnet test backend\PayPlanner.Api.Tests\PayPlanner.Api.Tests.csproj --no-restore -c Release
```

The full release environment needs an isolated synthetic PostgreSQL, `PAYPLANNER_TEST_POSTGRES`, `PAYPLANNER_TEST_PG_DUMP`, `PAYPLANNER_TEST_PSQL`, `CI=true`, the installed browsers and pinned Playwright CLI (`PAYPLANNER_TEST_PLAYWRIGHT_CLI`/`PAYPLANNER_TEST_BROWSER`). The separate restored-CRM HTTP/browser step additionally sets `PAYPLANNER_TEST_RESTORED_BROWSER=true` and reuses the Release build with `--no-build --no-restore`. Follow the exact prerequisites, filter and ordering in [release-checks.yml](../.github/workflows/release-checks.yml); a plain local `dotnet test` without them does not qualify PostgreSQL or browser coverage. Never point these checks at production data or services.

For changed dependencies and the final release workflow, also keep the package security gate:

```powershell
npm audit --audit-level=moderate
```

`npm run lint` can finish with warnings while still returning exit code 0. Treat new warnings in touched files as work to fix or explain.

## Targeted Checks

Choose the smallest set that proves the change during implementation, then the complete applicable gate at final handoff or release. Repeat a successful full gate only after a relevant change, failure or unresolved concern:

- Backend controller/service change: with the local safety environment above, `dotnet test backend\PayPlanner.Api.Tests\PayPlanner.Api.Tests.csproj -c Release --filter "FullyQualifiedName~<TestClassOrArea>"`.
- Frontend routing or permission change: `npm run test:guard`.
- Frontend component or hook change: run the closest Vitest file with `npx vitest run <path>`.
- Frontend integration change: `npm run test:integration '--' <exact.integration.test.tsx>`; multiple exact files are supported.
- Date/time behavior change: `npm run audit:dates:test` plus the relevant unit tests.
- New or removed frontend section, HTML form, controller, endpoint, or background service: `npm run audit:surface:update`, then `npm run audit:surface:test` and `npm run audit:surface`.
- Visual or responsive change: `npm run test:visual-smoke` or a focused browser smoke on the changed screen.
- File upload/download change: `npm run test:browser-downloads` plus backend upload/download tests.

## CI Gate Before Deploy

[PR workflow](../.github/workflows/pull-request.yml) calls [hosted release checks](../.github/workflows/release-checks.yml) and [PostgreSQL upgrade](../.github/workflows/unified-schema-qualification.yml). For the current matrix, `PayPlanner PR Gate` requires 24 successful hosted checks plus `review-schema` before it can pass. Check the current required contexts on protected `main` as well. Keep the PR current with its base. Skipped, failed, missing or cancelled jobs block qualification.

| Boundary | Evidence for the candidate |
| --- | --- |
| Frontend | Windows 2025 jobs for guard/unit, lint, both TS projects, audits, strict readiness and build, plus separate `frontend-integration`. |
| Backend | Format and strict restore, analyzed Release build, complete discovery manifest and runtime. [16 hosted shards](../.github/workflows/release-shard.yml) (`0..15`) use disposable PostgreSQL 17. `backend-union` verifies complete coverage. `backend-browser` checks the five restored cases separately against the build. |
| Other hosted checks | Ubuntu 24.04 runs Linux filesystem checks and the independent schema qualification with PostgreSQL 18.6. Keep Linux permission and symlink tests on Linux. Windows Git Bash cannot replace them. |
| Package | Hosted `package` assembles outputs. A packaged archive alone cannot qualify the release. Wait for every required result. |

For an authorized main push, [deploy workflow](../.github/workflows/deploy.yml) calls hosted verification again under job ID `backend-format`. `deploy-access` checks the trusted runner. The frontend and backend transfer jobs bind hosted packages to local artifact IDs on XSENUS. `deploy` requires frontend, hosted verification and backend qualification. It consumes these outputs without rebuilding. Manual deployment additionally requires the main ref and explicit `release_to_vps`. Never run it to test a PR.

Use native OpenSSH with the independently verified `VPS_SSH_HOST_FINGERPRINT` variable and `VPS_SSH_KEY` secret. Keep the fingerprint check before authentication. Never install CI infrastructure or run test databases on production. Preserve migration checks, backups, rollback, TLS and live verification per [runbook](deploy-runbook.md).

For each retry, inspect the exact failing step. Retain immutable attempt history and diagnostics. Use only qualified producer outputs with matching source SHA, trusted workflow, SDK, manifest, runtime and artifact IDs as applicable. Require the complete test union and browser evidence. Missing or inconsistent evidence requires rerunning the affected producers and consumers. Never substitute another artifact or infer a passed job from filenames.

Run `node scripts/validate-deploy-workflow.mjs` and the corresponding regression tests after workflow changes. Keep matrix, success requirements, dependencies and validators in sync. A static validation cannot confirm a live run, artifact transfer or deployment.

The 26 October 2026 local verification exception covered only the integration of `e85d1f22` and `f696bb15`. It does not apply to new candidates.
