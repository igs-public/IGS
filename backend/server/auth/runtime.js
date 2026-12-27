'use strict';

function isAuthDisabled() {
  return process.env.DISABLE_AUTH === 'true' && process.env.NODE_ENV !== 'production';
}

module.exports = { isAuthDisabled };
