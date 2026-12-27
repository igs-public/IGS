# IGS Inventory

## Branches

- `server` is the default branch. It owns the frontend, counting PWA, API, SQLite and Docker builds.
- `electron` adds the Windows and macOS wrapper. See `apps/electron/README.md` on that branch.

A `vX.Y.Z` tag on server builds Docker images and desktop installers only in a repository with `IGS_PACKAGE_RELEASES=true`.
When creating a hosted repository, set its default branch to `server`.
After a fresh clone, run `npm ci` at the repository root. If only `server`
is checked out locally, run `git branch --track electron origin/electron`
once before syncing. Use a separate clone for desktop builds if this
checkout also serves as the source for local clones.

Develop shared changes on `server`. The backend package version is authoritative.
For a new release use `npm run version:set -- X.Y.Z` on that branch and review
the two backend manifests and reviewed hashes. This command creates no tag.
Run `npm run check`, `npm run test:imports` and `npm run test:full` before
committing. Use `npm run audit:all` for the dependency audit.

A push to server runs validation and then synchronizes the exact server commit
into electron. Branch pushes validate and synchronize without packaging. On the distribution
repository, matching tags build Windows x64 and Intel Mac installers plus Linux
AMD64 and ARM64 Docker images. Packaging is disabled by default.
Use `npm run sync:desktop` for a local rehearsal. The command updates your local
electron branch only. Fetch and fast-forward it from the host after hosted builds
before starting desktop work. Keep wrapper changes in apps/electron.

Ordinary pushes create test reports. For an official release tag the current
server tip with the matching version. See [release checks](docs/TESTING.md).
No release job deploys directly to a running installation.

Run one copy of the inventory on a computer with Docker Compose. Open the
office app at `/app.html` and the counting app at `/phone.html`. Both use the
same accounts, items and stock movements.

```text
Browser or installed PWA
  └── web (Nginx) ── /api/* ── api (Node.js + Express)
                               ├── /data       SQLite with photos, compressed imports
                               └── /backups    encrypted recovery archives
```

SQLite runs inside the API process. Only the web service publishes a port.
Keep one API instance attached to the data volume.

## Local inventory

Run `./deploy/docker/dev.sh` from the repository root. The standard project is `igs-v3`. The first administrator token is in `.igs-deploy/v3-setup/token.txt`. Keep .env private and store a separate copy of the backup password.

- [Office](http://localhost:8080/app.html)
- [Counting](http://localhost:8080/phone.html)
- [Readiness](http://localhost:8080/api/ready)

Only this computer can open those URLs. Set IGS_V3_PORT in .env to change the port. Use `./deploy/docker/update.sh` for later updates. Keep the same project name and volumes. Existing v2 installations require separate storage.

See the [workflow guide](docs/V3-PREVIEW.md), [backup and recovery](deploy/docker/README.md), [database diagram](docs/DATABASE-V3.md) and [test instructions](docs/TESTING.md).

## Open source and redistribution

Original IGS code is licensed under [AGPL-3.0-only](LICENSE).
See [third-party notices](THIRD_PARTY_NOTICES.md). Use open source dependencies
only. Run `npm run licenses:check` before installing or packaging. Review new
license texts, bundled modules, platform binaries, archive integrity and
upstream source changes before recording reviewed hashes with
`node tools/check-licenses.js --record-review`. Never regenerate hashes in CI.

Run `npm run licenses:source` from a reviewed checkout before building release
images and installers. This requires Python 3 and curl. It packages tracked
working files and verified source inputs in the ignored release/igs-source.zip.
Inspect the archive for private material. Regenerate after every change.
Distribute the ZIP beside the installers. For a network deployment, include
`-f docker-compose.source.yml` after the normal Compose files to serve the ZIP
on the license page. Verify the link as a regular user. Recreate the web
container after replacing this file. Keep matching archives available for
every distributed version. CI artifacts expire and are only for staging. Do not distribute a
build with missing or stale sources. For modifications see the
[rebuild guide](frontend/licenses/sources.md). Keep local data outside Git.

## Privacy checks

After cloning the server or electron branch, run the usual `npm ci` from
the repository root. Both `npm ci` and `npm install` install or refresh the
privacy hooks automatically before you start editing. Git clone alone,
`--ignore-scripts`, and installing only subprojects skip this step. Use
`npm run privacy:install` for manual repair. An exported source directory
without its own Git checkout skips hook setup.

The installer downloads the MIT-licensed
[Gitleaks](https://github.com/gitleaks/gitleaks) CLI using pinned archive
checksums. Existing custom hooks are preserved. Scans run locally, including
before commits and pushes. Use Python 3, curl and Git. The scanner never
needs an inventory login. Run `npm run privacy:check` before sharing anything.

Keep the Git author set to the project identity or a GitHub no-reply address.
Review findings locally. The identifier in a warning is the first ten hex
characters of SHA-256 of the repository-relative path. The allowlist contains
only hashes of existing reviewed test literals, placeholders and attribution
addresses bound to their paths. Do not regenerate it automatically. If a
real secret was committed, revoke it and remove it from history before sharing.

Hooks can be bypassed. CI checks happen after a push. Only share reviewed
release files, never the entire working folder. Inspect binary assets,
archives and metadata separately. Use a clean checkout for release builds.
