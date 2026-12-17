'use strict';
const { processRequest } = require('../lib/request-core');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const len = Number(req.headers['content-length'] || 0);
  if (len > 20 * 1024) {
    res.status(413).json({ ok: false, message: '요청이 너무 큽니다.' });
    return;
  }
  const out = await processRequest(req, req.body);
  for (const [k, v] of Object.entries(out.headers || {})) res.setHeader(k, v);
  res.status(out.status).json(out.json);
};
