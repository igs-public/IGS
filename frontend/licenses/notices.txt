# IGS Inventory third-party notices

IGS contributors license the original application under AGPL-3.0-only. Independent
components retain their own copyrights and terms. There is no warranty. See
[LICENSE](LICENSE) and the [in-app license directory](frontend/licenses/).

## Browser components

| Component | Release | Terms and modifications |
| --- | --- | --- |
| [JsBarcode](https://github.com/lindell/JsBarcode) | 3.11.6 | MIT. IGS supplies a separate loader shim. |
| [Quagga2](https://github.com/ericblade/quagga2) | 1.8.4 | MIT. Local bundle only. |
| [ZXing Browser](https://github.com/zxing-js/browser) | 0.1.5 | MIT. The source map matches 193 modules of @zxing/library 0.21.0. Preserve Apache-2.0 from its LICENSE alongside the MIT browser notice. |
| [BarcodeDetector polyfill](https://github.com/undecaf/barcode-detector-polyfill) | 0.9.21 | MIT. IGS exposes the class on window and adapts ZBar startup for Safari. |
| [ZBar WASM](https://github.com/undecaf/zbar-wasm) | 0.9.15 | Ferdinand Kasper and ZBar contributors, LGPL-2.1-or-later. Native ZBar 0.23.90. Source map reference removed. |
| [qrcode](https://github.com/soldair/node-qrcode) | 1.5.1 | MIT. Added provenance header. Includes dijkstrajs and encode-utf8 (LinusU, MIT). |
| [qr-scanner](https://github.com/nimiq/qr-scanner) | 1.4.2 | MIT. Based on jsQR and ZXing, Apache-2.0. IGS extracts the classic worker from the module worker. |
| [SheetJS Community Edition](https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz) | 0.20.3 | Apache-2.0. Unmodified dist/xlsx.full.min.js. |

See [browser notices](frontend/licenses/browser.txt), [SheetJS](frontend/licenses/SheetJS.txt)
and [LGPL 2.1](frontend/licenses/LGPL-2.1.txt). Additional upstream credits in the
browser file cover supporting libraries. Reference versions for supporting
credits do not establish the exact version of every inlined module.

## API and desktop

[Server notices](frontend/licenses/server.txt) cover the server lock including
optional platforms. Sharp 0.35.5 (Apache-2.0) uses libvips and codecs. See
[native notices](frontend/licenses/libvips.md), [LGPL 3](frontend/licenses/LGPL-3.0.txt)
and [source and replacement instructions](frontend/licenses/sources.md).
Electron 44.13.3 ships its MIT license and Chromium component notices in
LICENSE.electron.txt and LICENSES.chromium.html in the application resources
on macOS or next to the executable on Windows. The bundled Node runtime and
OS packages retain their respective licenses. For Docker inspect the actual
image, including /usr/share/doc in Debian and /lib/apk/db/installed in Alpine.
