/* Shared offline Excel dependency; no parser work until the first Excel operation. */
(function () {
  'use strict';
  let pending;
  window.IGSExcel = {
    load() {
      if (pending) return pending;
      if (window.XLSX) return (pending = Promise.resolve(window.XLSX));
      pending = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/vendor/sheetjs/xlsx.full.min.js';
        script.onload = () => {
          if (window.XLSX) resolve(window.XLSX);
          else script.onerror();
        };
        script.onerror = () => {
          script.remove();
          pending = undefined;
          reject(new Error('Excel parser could not load. Please retry.'));
        };
        document.head.appendChild(script);
      });
      return pending;
    },
  };
})();
