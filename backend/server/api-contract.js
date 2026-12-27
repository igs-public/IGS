'use strict';

const API_VERSION = '1';

function apiMetadata({ appVersion, csrfProtected }) {
  return {
    apiVersion: API_VERSION,
    appVersion,
    authentication: {
      type: 'session-cookie',
      csrfProtected,
    },
    capabilities: {
      siteContext: true,
      recoveryBackup: true,
      recoveryRestore: true,
      inventoryOperations: true,
      integrationReceive: true,
      sync: true,
      apiTokens: true,
      cursorPagination: true,
      metrics: true,
      runtimeBranding: true,
    },
    deployment: { tenancy: 'single-company', companyId: 'local-company' },
  };
}

module.exports = { API_VERSION, apiMetadata };
