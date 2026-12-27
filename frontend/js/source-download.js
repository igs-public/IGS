// A private server can mount the matching archive separately. SPA fallbacks
// may return HTTP 200 with HTML for missing files, so check the media type.
(async () => {
  const url = '/igs-source.zip';
  try {
    const response = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    if (!response.ok || !/^application\/(zip|octet-stream)\b/i.test(response.headers.get('content-type'))) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = 'igs-source.zip';
    link.textContent = 'Download matching IGS and native library sources (ZIP)';
    document.getElementById('source').replaceChildren(link);
  } catch {
    // Keep the offline instructions visible.
  }
})();
