// 零相依的本機靜態伺服器。用法：node scripts/serve.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
};

export function serve(port = 0, base = '/') {
  const server = http.createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    if (!p.startsWith(base)) { res.writeHead(404).end(); return; }
    const rel = p.slice(base.length);
    let file = path.join(root, rel);
    if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    if (rel.startsWith('audio/') && !fs.existsSync(file)) {
      const alt = path.join(root, 'build', rel);
      if (alt.startsWith(root + path.sep) && fs.existsSync(alt)) file = alt;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    fs.stat(file, (statErr, stat) => {
      if (statErr || !stat.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }).end('404'); return; }
      const ext = path.extname(file).toLowerCase();
      const contentType = types[ext] || 'application/octet-stream';
      const isAudio = contentType.startsWith('audio/');
      const headers = { 'content-type': contentType, 'cache-control': 'no-cache' };
      if (isAudio) headers['accept-ranges'] = 'bytes';

      const range = req.headers.range;
      if (isAudio && range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!m) {
          res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end();
          return;
        }
        let start = m[1] === '' ? null : Number(m[1]);
        let end = m[2] === '' ? null : Number(m[2]);
        if (start === null && end === null) {
          res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end();
          return;
        }
        if (start === null) {
          start = Math.max(0, stat.size - end);
          end = stat.size - 1;
        } else if (end === null || end >= stat.size) {
          end = stat.size - 1;
        }
        if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= stat.size) {
          res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end();
          return;
        }
        headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
        headers['content-length'] = end - start + 1;
        res.writeHead(206, headers);
        if (req.method === 'HEAD') { res.end(); return; }
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }

      headers['content-length'] = stat.size;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).pipe(res);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await serve(Number(process.argv[2]) || 8080);
  console.log(`http://localhost:${server.address().port}/`);
}
