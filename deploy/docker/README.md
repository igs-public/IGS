# Local Docker operations

Run commands from the repository root. Docker Compose defaults to project `igs-v3`, one API and one web container. Only 127.0.0.1 receives connections. The v3 filename is a compatibility link to the default file. The v2 files belong to the previous stack and its qualification tests.

## First start

Run `./deploy/docker/dev.sh`. It generates a private .env if missing. Preserve the session secret and a separate copy of the backup password. The first administrator needs the token from `.igs-deploy/v3-setup/token.txt`. Sign in at [the office](http://localhost:8080/app.html).

Use `docker compose ps` to check both services. Use `docker compose stop` and `docker compose start --wait` to stop and resume. Preserve the project name and its volumes. Removing volumes destroys local data.

## Update and roll back

Run `./deploy/docker/update.sh` on a running stack. It tags the current images, builds from this checkout, writes a verified backup and starts the new version. Check the office, stock totals and `/api/ready`. For a compatible image rollback use `./deploy/docker/rollback.sh`. This retains the current database. Rollback only supports the last saved pair and requires the API container to still exist.

## Recovery drill

Run `./deploy/docker/backup.sh` to create an extra encrypted snapshot. Run `./deploy/docker/verify-backup.sh` to restore the newest archive in a temporary directory and check integrity, foreign keys and import hashes. Pass a filename to test an older backup. Daily archives rotate after seven copies. Manual backups remain until removed. Copy verified archives off the Docker host, keeping the password separately.

```sh
docker compose exec api ls /backups
docker compose cp api:/backups/ARCHIVE.igsbackup /path/to/private/storage/
```

For recovery, stop writes. Substitute a verified filename below. Use a fresh volume name and preserve the original volume.

```sh
docker compose stop
docker compose run --rm --no-deps -v igs-recovery:/recovery api node v3/restore.js /backups/ARCHIVE.igsbackup /recovery/data
```

The recovered store is under `/recovery/data`. To inspect it, use a separate Compose project with this volume mounted at /recovery, IGS_DATA_DIR set to /recovery/data and SQLITE_DB_PATH set to /recovery/data/igs-inventory.sqlite. Give it a separate backup volume, setup directory and port. Check users, invoice totals, stock and source files before switching over. Sessions are deliberately excluded from backups.
