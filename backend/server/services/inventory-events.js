'use strict';

// The API is a single SQLite writer. Browsers fetch current rows using their
// own permissions and active site. The stream carries no records or IDs.
function installInventoryEvents(app, requirePermission) {
  const clients = new Set();
  app.get('/api/inventory-events', requirePermission('inventory.read'), (req, res) => {
    // Never persist an old session snapshot when a long-lived request ends.
    req.session = null;
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    clients.add(res);
    const heartbeat = setInterval(() => {
      if (!res.write(': keepalive\n\n')) res.end();
    }, 20000);
    // Reconnect through the normal session and permission checks periodically.
    const expire = setTimeout(() => res.end(), 120000);
    res.once('close', () => {
      clearInterval(heartbeat);
      clearTimeout(expire);
      clients.delete(res);
    });
  });

  app.use('/api', (req, res, next) => {
    const resource = req.path.split('/')[1];
    if (['POST','PUT','PATCH','DELETE'].includes(req.method) &&
        ['items','inventory-lots','inventory-operations','locations','item-locations','map',
          'stock','consumption','discards','sync','invoices','pos','departments','suppliers','site-context'].includes(resource)) {
      res.once('finish', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return;
        for (const client of clients) {
          if (!client.writableEnded && !client.write('data: refresh\n\n')) client.end();
        }
      });
    }
    next();
  });
}

module.exports = { installInventoryEvents };
