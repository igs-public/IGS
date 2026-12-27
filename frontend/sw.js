'use strict';

// Inventory is online-only. Never cache authenticated pages, API calls or writes.
// Pick up the new worker without reloading a partially completed count.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin ||
      !['/', '/app.html', '/login.html', '/phone.html', '/index.html'].includes(url.pathname)) return;

  event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(`<!doctype html>
    <html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>IGS Inventory · Offline</title>
    <style>body{font:1rem/1.5 system-ui;max-width:26rem;margin:15vh auto;padding:1.5rem;color-scheme:light dark}
    h1{font-size:1.4rem}a{display:inline-block;padding:.7rem 1.2rem;background:#2456ac;border-radius:.5rem;color:white}</style>
    </head><body><h1>Inventory server unavailable</h1>
    <p>Check your Wi-Fi and the IGS server. You need a connection to view or change stock.</p>
    <a href="">Try again</a></body></html>`, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })));
});
