# IGS Inventory desktop

On first launch, choose one mode. The app remembers the choice and asks you to sign in when reopened.

- **This computer** creates or reopens a private v3 database. Create your first administrator in the app. No Docker or setup token is required. The embedded API starts on a random loopback port, accepts only the desktop session and exits with the app. Other devices cannot connect.
- **Shared server** opens the server's web interface and uses its accounts and inventory. Enter its HTTPS origin, for example `https://inventory.example.org`. For Docker running on the same computer use `http://127.0.0.1:8080`. The server must already be running. Use that same HTTPS site on your phone for counting.

Use **Inventory → Change mode / Reset connection** to close the current session and choose again. Save work first. This keeps your local inventory, accounts and backups. No data moves between modes. A failed connection returns to the chooser without starting a second database.

## Local recovery

Use **Inventory → Open local data folder**. Local mode uses the app's per-user `local-v3` directory. It does not reuse Docker volumes or older desktop databases. The local server schedules encrypted backups while the app runs. Copy backups off the computer and keep a separate secure copy of `backup-password.txt`. Anyone with that file can decrypt those archives. Do not delete or regenerate it. Use the verified backup button in Settings before upgrades.

## Build from source

Use an official Node 22.23.4 or newer, npm, Git and a clean checkout. From the repository root run

```sh
npm ci
npm --prefix apps/electron ci
npm --prefix apps/electron test
npm --prefix apps/electron start
```

Run builds sequentially because they share a staging folder.

```sh
npm --prefix apps/electron run mac
npm --prefix apps/electron run win
```

Build Mac images on macOS. The output is in `release/electron`. These are local test packages. The Mac builds use ad hoc signing without notarization. Windows builds require a signing certificate for verified publisher status.

Use the same checkout for the server and desktop builds. The build reads tracked frontend and backend files from the working tree, applies the same v3 page generator as Docker and installs locked production dependencies for each target. It never fetches a moving branch during packaging. Shared mode loads the deployed UI directly. Local mode uses the snapshot included in the package.

After a build, run `node apps/electron/test/smoke.js "/path/to/executable"` with the unpacked executable. The test uses a temporary user profile. Set `IGS_TEST_SERVER` to an existing v3 origin to also check the remote login screen. No remote credentials are needed.

## GitHub builds

The unified inventory workflow starts on server. It validates, synchronizes
electron, and tests the desktop modes. Only a distribution tag with packaging
enabled builds the Windows x64 and Intel Mac installers. Desktop-only pushes run validation. The next
server build includes the new wrapper. Only a matching vX.Y.Z tag on server
can publish the installers, sources, checksums and Docker images together.
See docs/TESTING.md for release and retry procedures. Installers are not
commercially signed or notarized.
