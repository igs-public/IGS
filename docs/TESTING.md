# Testing Inventory v3

Run commands from the repository root on macOS or Linux. Install Node.js 22.23.4 or later and npm.

```sh
npm ci
npm --prefix backend/server ci
npm test
```

For browser checks install the browsers that match the locked Playwright version. Linux CI also installs the system dependencies with the Playwright `--with-deps` option.

```sh
./node_modules/.bin/playwright-core install chromium webkit
npm run check:release
```

The office tests can also use installed Chrome with `IGS_CHROME_CHANNEL=chrome`. WebKit needs its matching Playwright build. Use Docker Compose v2 for the integration tests.

## Choosing a test

| Command | Coverage |
| --- | --- |
| `npm test` | Web unit tests and all v3 database and recovery tests. No Docker required. |
| `npm run test:accuracy` | Daily sales and weekly stock over a simulated year, with independent balances, corrections, missed reports and import exceptions. |
| `npm run test:recovery` | Kill a disposable writer inside an invoice or count transaction, simulate SQLite storage exhaustion and interrupt or damage a backup. Check rollback and recovery. |
| `npm run test:api` | Two and three independent sessions, permissions, stale writes, duplicate operations, logout and backup restoration. |
| `npm run test:browser` | First setup, stock, orders, invoice imports, restart persistence, settings and phone workflows including lost responses. |
| `npm run test:scale` | Two simulated years, 2,000 items and 208,000 movements. Compare every report row after restore. |
| `npm run test:full` or `npm run check:release` | Unit, two-year, browser, API and fresh-container recovery checks. This is the v3 pull request job. |
| `npm run test:stress` | Five years, 25,000 items and 1,040,000 movements on disk, then a separate Docker workload with 5 and 10 simultaneous clients. |
| `npm run test:soak:smoke` | One minute of the endurance workload. |
| `npm run test:soak` | Two hours of the endurance workload. |
| `npm run test:overnight` | Eight hours of the endurance workload. |
| `npm run test:compat` | Shared backend and v2 compatibility tests in a separate pull request job. `npm run check` combines these with `npm test`. |

The endurance commands import 3,000 generated products, split the time equally between two and three clients and run a count race and discard retry every three seconds. They record latency, expected conflicts and API process memory. Keep the computer awake. An unexpected response, a duplicate posting or a disagreement between clients fails the run.

## Isolation and results

The Docker runner creates a unique `igs-test-*` project with a Docker-assigned loopback port, separate volumes, generated secrets and a temporary setup directory. It ignores the local .env and Compose overrides. Each run removes its project on normal completion or a reported test failure. If the runner itself is forcibly stopped, check `docker compose ls` for its specific project before cleaning anything up. Never remove the inventory volumes.

Each Docker run prints the path to its Markdown report under `test-results/`. The same directory contains step timings and, for concurrent runs, session measurements in JSON Lines format. The v3 CI job uploads these results even on failure. Backups stay in the disposable project. Recovery checks restore into a fresh container's temporary directory and compare the ledger with the clients' final balances.

## Private store fixtures

To replay private files, create the ignored file `.igs-deploy/fixtures.json`. Set `invoices` and `cartons` to directories of CSV files and `movements` to a directory of TTX files. Use absolute paths or paths relative to the project root. Omit unused directories. Optionally set `weightCode` and `groupCode` to decimal strings for a weighed item and a shared register code. Prefer storage outside the repository.

An optional `expected` object can specify `files`, `counters`, `movements`, `invoices`, `invoiceLines`, `barcodes`, `reports`, `units`, `cartonReviews`, `weight` and `groupUnits`. Keep the file and test output private. Run `npm run benchmark:v3` for in-memory checks or `npm run test:fixtures` for an isolated HTTP replay. These commands read the input files without modifying them.

Browser tests use simulated phone dimensions. Check physical camera scanning, printer output and installation on the target device separately.

## GitHub Actions

Branch pushes and PRs run validation with read-only credentials. The hosted Linux scale job tests accuracy, process termination, recovery and five years of movement history independently of Docker. The smoke, stress and soak jobs also use Docker. Run the eight-hour overnight test locally. Never run private imports in Actions. Manual dispatch and schedules require the workflow on the default branch.

## Unified releases

Set the Actions variable `IGS_PACKAGE_RELEASES` to `true` only on the distribution
repository. Development branches and tags run tests and synchronize revisions.
Private distribution repositories keep both Docker image archives in private release assets
alongside the desktop installers and checksums. They skip registry login and
publication. Only a matching version tag builds the packages in private mode.
Image archives contain the tested API and web images with architecture-specific
test tags. Load them using docker load and inspect the image names before use.
Registry deployment instructions below apply only to registry releases.

The inventory workflow runs on every server push and version tag. Provision both
branches before the first run. The runner needs permission to fast-forward
electron with the repository token. Protect server, electron and version tags
against untrusted updates. Changes to workflow files may need a maintainer to
sync those files into electron first if the token cannot write workflows.

Validation precedes synchronization. Shared drift, merge conflicts, stale server
tips or a mismatched tag stop the run. The revision-pair artifact pins both
commits for retries. Re-run failed build jobs within 14 days. A full rerun
without a saved pair fails closed. If synchronization failed before pinning,
start a fresh run after correcting the cause.

Only a tag like `v0.0.43` matching the backend version can publish. Both Linux
architectures and both native smoke tests must pass. The release includes
separate source archives, the pinned revisions and checksums. Registry and
release operations are not atomic. On failure inspect partial registry tags and
the draft, then retry the same run. A published release is never replaced.
Use the web and API image tags without the leading v.

To use the released pair in a future deployment, authenticate Docker to GHCR for private packages, set `IGS_REGISTRY=ghcr.io/OWNER` with a lowercase owner and `IGS_VERSION=X.Y.Z` alongside the usual server secrets and layer `docker-compose.registry.yml` over `docker-compose.yml`. Inspect the resolved services with `docker compose -f docker-compose.yml -f docker-compose.registry.yml config --images`. Update the version for both services together. There is no automatic deployment or floating latest tag.
