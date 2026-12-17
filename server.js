'use strict';
/**
 * 로컬 개발 전용 서버. (Vercel 배포에는 사용되지 않습니다 — 배포 시에는 site/ 정적 파일과 api/ 함수만 올라갑니다.)
 * 실행: node server.js   →  http://localhost:3000
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

// .env 읽기(의존성 없이). 이미 설정된 환경변수는 덮어쓰지 않는다.
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
} catch (_) { /* .env 없음 */ }

const { processRequest } = require('./lib/request-core');
const ROOT = path.join(__dirname, 'site');
const PORT = Number(process.env.PORT || 3000);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

function readBody(req, limit = 20 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/request') {
    res.setHeader('Cache-Control', 'no-store');
    let out;
    try {
      const raw = req.method === 'POST' ? await readBody(req) : '';
      out = await processRequest(req, raw);
    } catch (e) {
      out = { status: 413, json: { ok: false, message: '요청이 너무 큽니다.' } };
    }
    res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8', ...(out.headers || {}) });
    res.end(JSON.stringify(out.json));
    return;
  }

  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch (_) { rel = '/'; }
  const file = path.join(ROOT, rel.endsWith('/') ? rel + 'index.html' : rel);
  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403).end('Forbidden'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, () => console.log(`로컬 서버: http://localhost:${PORT}`));
