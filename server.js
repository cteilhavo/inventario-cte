const express = require('express');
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
