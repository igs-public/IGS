# Building and replacing libraries

Use igs-source.zip supplied alongside the matching release or on the license page.
Unzip it and work in the igs directory. Install Node 22.23.4 or later,
Python 3 and Docker Compose. Run npm ci, npm --prefix backend/server ci
and, for desktop builds only, npm --prefix apps/electron ci. See README.md for development and testing.
Initialize a local Git checkout and track the supplied source files before
running desktop builds. No service credentials or production data are needed.

The native directory contains original compressed sources and patches named
by URL basename. Identify them with native-sources.json (URL and SHA-256).
Extract extensionless archives as gzip tar files. Keep license notices intact.
You may modify, replace and debug the LGPL libraries, including by reverse
engineering for debugging those modifications.

## Scanning

Extract the undecaf/zbar-wasm commit f4e23d168542ffafce9ae2b8684976d1e847707e.
Use its Makefile with Emscripten, autotools and npm, placing zbar-0.23.90.tar.gz
beside the Makefile. Apply your changes to the extracted sources. Follow the
upstream build instructions. Replace frontend/vendor/barcode-detector-polyfill/
zbar.wasm and zbar-wasm.js (dist/index.js) together. Preserve the zbarWasm
global. Rebuild the web image or desktop application and reload the scanner.

## Images

The sharp-libvips v1.3.4 build scripts and versions.properties specify the
Linux and macOS build inputs. Use build.sh for your target and the supplied
source archives for the URLs in build/posix.sh. Windows uses build-win64-mxe
v8.18.7 with the web static configuration from build/win.sh. Follow its build
instructions for the MXE toolchain. Replace the matching library under
backend/server/node_modules/@img/sharp-libvips-<platform>/lib or the DLLs
inside @img/sharp-win32-x64/lib. Use a compatible ABI. To rebuild the binding,
use the sharp v0.35.5 source and its node-gyp build instructions against
your replacement libvips. Apply replacements after npm ci and before packaging
in apps/electron/build.js or deploy/docker/Dockerfile.api. The desktop runtime
is outside app.asar in resources/runtime. Rebuild and sign your modified app
with your own identity or use a local ad hoc build. Test uploads and resizing.

Rebuild the source bundle after changes and offer that exact bundle alongside
the binaries and to network users. Keep all dependencies' required notices.
