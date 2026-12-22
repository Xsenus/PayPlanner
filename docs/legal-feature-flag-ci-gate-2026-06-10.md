# Legal feature flag CI gate

Дата: 2026-06-10.

## Scope

Roadmap item: Milestone 8, "Добавить feature flag tests для legal/calendar integrations".

## Coverage

- `test:legal-flags:strict` uses `scripts/run-legal-readiness-report.mjs --public-only --skip-e2e --skip-load --fail-on-enabled-legal-flags`.
- `.github/workflows/release-checks.yml` runs the strict gate before packaging. See the [production approval and failure rules](crm-legal-module-release-runbook.md#4-feature-flags) for the release policy.
- `scripts/legal-feature-readiness.test.mjs` exercises the CLI with an isolated transport, including errors and alternate endpoints.
- `LegalFeatureFlagCiGateTests` protects the CI wiring, the strict script options, and disabled-by-default flags in `backend/appsettings.json`.

## Targeted checks

```powershell
dotnet test backend\PayPlanner.Api.Tests\PayPlanner.Api.Tests.csproj --filter LegalFeatureFlagCiGateTests
$env:PAYPLANNER_READINESS_API_URL='https://api.elitpravo.com/api'; npm run test:legal-flags:strict
```

On 2026-06-10 the original run passed with all legal flags off. The production approval was added on 2026-12-22.
