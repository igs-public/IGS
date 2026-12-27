/**
 * jsbarcode-shim.js
 *
 * qrcode.min.js is a CommonJS/UMD bundle that sets window.module as a
 * side-effect in some environments. If window.module is defined when
 * JsBarcode.all.min.js loads, JsBarcode enters its CommonJS branch and
 * crashes with "Cannot read properties of undefined (reading 'call')".
 *
 * This shim runs between the two <script> tags to clear any stray
 * window.module so JsBarcode always takes the browser-global path.
 */
(function () {
  try { window.module = undefined; } catch (e) {}
  try { delete window.module; } catch (e) {}
})();
