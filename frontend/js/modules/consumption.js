/** Legacy hash entry: in-house consumption uses the normal atomic discard flow. */
'use strict';
window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES.consumption = {
  init(container) {
    return window.IGS_PAGES.scan.init(container, {
      action: 'discard', reason: 'In-house consumption',
    });
  },
};
