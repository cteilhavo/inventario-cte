const express = require('express');
const zlib = require('zlib');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT_DIR = __dirname;

// Prevent serving server/project metadata files directly
const BLOCKED_PATHS = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/gitignore',
  '/README.md',
]);

app.use((req, res, next) => {
  if (BLOCKED_PATHS.has(req.path)) {
    return res.status(404).end();
  }
  next();
});

// Lightweight gzip compression for compressible responses (no extra npm dependency)
const COMPRESSIBLE_RE = /\.(html|js|css|svg|json|webmanifest|txt)$/i;
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const accept = String(req.headers['accept-encoding'] || '');
  if (!accept.includes('gzip')) return next();
  const isRootOrHtml = req.path === '/' || !path.extname(req.path) || COMPRESSIBLE_RE.test(req.path);
  if (!isRootOrHtml) return next();

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const chunks = [];
  let decided = false;
  let shouldZip = false;

  function decide() {
    if (decided) return;
    decided = true;
    const ct = String(res.getHeader('Content-Type') || '');
    const ce = res.getHeader('Content-Encoding');
    shouldZip = !ce && /(text\/|javascript|json|svg|xml|manifest)/i.test(ct);
  }

  res.write = (chunk, encoding, cb) => {
    decide();
    if (!shouldZip) return origWrite(chunk, encoding, cb);
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    if (typeof cb === 'function') cb();
    return true;
  };

  res.end = (chunk, encoding, cb) => {
    decide();
    if (!shouldZip) return origEnd(chunk, encoding, cb);
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    const buf = Buffer.concat(chunks);
    if (buf.length < 1024) {
      res.setHeader('Content-Length', buf.length);
      return origEnd(buf, undefined, cb);
    }
    zlib.gzip(buf, { level: 6 }, (err, zipped) => {
      if (err) {
        res.setHeader('Content-Length', buf.length);
        return origEnd(buf, undefined, cb);
      }
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', zipped.length);
      origEnd(zipped, undefined, cb);
    });
  };
  next();
});

app.get('/admin', (req, res) => {
  res.redirect(302, '/?admin=1');
});

app.get('/prof', (req, res) => {
  res.redirect(302, '/?prof=1');
});

app.get('/vendor/jsqr.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=604800');
  res.sendFile(path.join(ROOT_DIR, 'node_modules', 'jsqr', 'dist', 'jsQR.js'));
});

app.use(
  express.static(ROOT_DIR, {
    dotfiles: 'ignore',
    index: ['index.html'],
    extensions: ['html'],
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      } else if (filePath.endsWith('sw.js') || filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (/\.(png|jpg|jpeg|svg|ico|webp)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=604800');
      } else if (/\.(js|css)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
      }
    },
  })
);

app.get('/', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'index.html'));
});

app.use((req, res) => {
  if (req.method === 'GET' && req.accepts('html')) {
    return res.sendFile(path.join(ROOT_DIR, 'index.html'));
  }
  res.status(404).json({ error: 'Not found' });
});

app.listen(PORT, HOST, () => {
  console.log(`Inventário CTE listening on http://${HOST}:${PORT}`);
});
