'use strict';
/**
 * 신청 폼 처리 공통 로직 (api/request.js 와 server.js 가 함께 사용).
 * 토큰·Base ID 는 서버 환경변수에서만 읽는다. 클라이언트로 내보내지 않는다.
 */

const SCHOOL_LEVELS = ['초등', '중등', '고등', '특수학교'];
const AREAS = ['IEP·생기부', '수업활동지', '학급운영서식', '연수·컨설팅', '기타'];
const MAX = { name: 50, school: 100, email: 100, detail: 2000 };
const TABLE = () => process.env.AIRTABLE_TABLE || 'TeacherRequests';

/* ---------------- 검증 ---------------- */

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

// 한국 전화번호: 숫자만 9~11자리, 0으로 시작 (010, 02, 031 등). 하이픈·공백 허용.
function normalizePhone(raw) {
  const digits = raw.replace(/[\s\-.()]/g, '');
  if (!/^0\d{8,10}$/.test(digits)) return null;
  if (digits.startsWith('02')) {
    // 02-XXX(X)-XXXX
    return digits.length === 9 || digits.length === 10
      ? digits.replace(/^(02)(\d{3,4})(\d{4})$/, '$1-$2-$3')
      : null;
  }
  if (digits.length === 10) return digits.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
  if (digits.length === 11) return digits.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3');
  return null;
}

function validate(body) {
  const errors = {};
  const name = str(body.name);
  const phoneRaw = str(body.phone);
  const email = str(body.email);
  const school = str(body.school);
  const level = str(body.level);
  const area = str(body.area);
  const detail = typeof body.detail === 'string' ? body.detail.trim() : '';

  if (!name) errors.name = '교사명을 입력해 주세요.';
  else if (name.length > MAX.name) errors.name = `교사명은 ${MAX.name}자 이내로 입력해 주세요.`;

  let phone = null;
  if (!phoneRaw) errors.phone = '연락처를 입력해 주세요.';
  else {
    phone = normalizePhone(phoneRaw);
    if (!phone) errors.phone = '연락처 형식을 확인해 주세요. 예: 010-1234-5678';
  }

  if (email) {
    if (email.length > MAX.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.email = '이메일 형식을 확인해 주세요.';
    }
  }
  if (school.length > MAX.school) errors.school = `소속학교는 ${MAX.school}자 이내로 입력해 주세요.`;
  if (level && !SCHOOL_LEVELS.includes(level)) errors.level = '학교급 선택값이 올바르지 않습니다.';
  if (area && !AREAS.includes(area)) errors.area = '요청영역 선택값이 올바르지 않습니다.';
  if (detail.length > MAX.detail) errors.detail = `요청 내용은 ${MAX.detail}자 이내로 입력해 주세요.`;
  if (body.consent !== true && body.consent !== 'true' && body.consent !== 'on') {
    errors.consent = '개인정보 수집·이용에 동의해 주세요.';
  }

  return { errors, value: { name, phone, email, school, level, area, detail } };
}

/* ---------------- IP 제한 ---------------- */

const memoryHits = new Map(); // 로컬(server.js) 전용
let warnedNoLimiter = false;

const LIMIT = () => Number(process.env.RATE_LIMIT_MAX || 5);
const WINDOW_SEC = () => Number(process.env.RATE_LIMIT_WINDOW_SEC || 600);

function clientIp(req) {
  const h = req.headers || {};
  if (process.env.VERCEL) {
    // Vercel 이 덮어쓰는 헤더만 신뢰한다.
    const v = h['x-real-ip'] || h['x-vercel-forwarded-for'] || h['x-forwarded-for'];
    return String(v || '').split(',')[0].trim() || 'unknown';
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

async function upstash(commands) {
  const res = await fetch(process.env.UPSTASH_REDIS_REST_URL.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.UPSTASH_REDIS_REST_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) throw new Error('upstash ' + res.status);
  return res.json();
}

/** 허용되면 true, 한도 초과면 false. 저장소 장애 시에는 신청을 막지 않는다(fail-open). */
async function underRateLimit(ip) {
  const max = LIMIT();
  const win = WINDOW_SEC();
  if (!(max > 0)) return true;

  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      const key = `sb:req:${ip}`;
      const out = await upstash([['INCR', key], ['EXPIRE', key, String(win), 'NX']]);
      return Number(out[0].result) <= max;
    } catch (e) {
      console.error('[rate-limit] shared store error:', e.message);
      return true;
    }
  }

  if (!process.env.VERCEL) {
    const now = Date.now();
    const arr = (memoryHits.get(ip) || []).filter((t) => now - t < win * 1000);
    if (arr.length >= max) { memoryHits.set(ip, arr); return false; }
    arr.push(now);
    memoryHits.set(ip, arr);
    return true;
  }

  if (!warnedNoLimiter) {
    warnedNoLimiter = true;
    console.warn('[rate-limit] 공유 저장소(UPSTASH_REDIS_REST_*)가 없어 앱 단 제한을 건너뜁니다. Vercel Firewall 의 Rate Limiting 규칙을 설정하세요.');
  }
  return true;
}

/* ---------------- Airtable ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function createRecord(fields) {
  const token = process.env.AIRTABLE_TOKEN;
  const baseId = process.env.AIRTABLE_BASE_ID;
  if (!token || !baseId) throw Object.assign(new Error('missing env'), { code: 'CONFIG' });

  const apiBase = (process.env.AIRTABLE_API_BASE || 'https://api.airtable.com').replace(/\/$/, '');
  const url = `${apiBase}/v0/${encodeURIComponent(baseId)}/${encodeURIComponent(TABLE())}`;
  const maxRetries = 4; // 대기: 약 0.4 / 0.8 / 1.6 / 3.2초 (+지터)

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) return;
    if (res.status === 429 && attempt < maxRetries) {
      await res.text().catch(() => '');
      await sleep(400 * 2 ** attempt + Math.floor(Math.random() * 150));
      continue;
    }
    // 응답 본문에는 개인정보가 없지만 로그에는 상태 코드와 오류 유형만 남긴다.
    let kind = '';
    try { kind = (await res.json()).error?.type || ''; } catch (_) { /* ignore */ }
    throw Object.assign(new Error('airtable ' + res.status + ' ' + kind), { code: res.status === 429 ? 'BUSY' : 'UPSTREAM' });
  }
}

/* ---------------- 진입점 ---------------- */

/**
 * @param {{method:string, headers:object, socket?:object}} req
 * @param {any} body 파싱된 본문(객체) 또는 문자열
 * @returns {Promise<{status:number, headers?:object, json:object}>}
 */
async function processRequest(req, body) {
  if (req.method !== 'POST') {
    return { status: 405, headers: { Allow: 'POST' }, json: { ok: false, message: 'POST 요청만 허용됩니다.' } };
  }

  // 같은 사이트에서 보낸 요청만 받는다(브라우저가 보내는 Origin 기준).
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch (_) { /* ignore */ }
    if (host !== req.headers.host) return { status: 403, json: { ok: false, message: '허용되지 않은 요청입니다.' } };
  }

  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = null; }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, json: { ok: false, message: '요청 형식이 올바르지 않습니다.' } };
  }

  // honeypot: 사람은 보지 못하는 칸이 채워지면 성공처럼 응답하고 저장하지 않는다.
  if (typeof body.website === 'string' ? body.website.trim() !== '' : body.website != null && body.website !== '') {
    return { status: 200, json: { ok: true } };
  }

  const ip = clientIp(req);
  if (!(await underRateLimit(ip))) {
    return {
      status: 429,
      headers: { 'Retry-After': String(WINDOW_SEC()) },
      json: { ok: false, message: '요청이 많습니다. 잠시 후 다시 시도해 주세요.' },
    };
  }

  const { errors, value } = validate(body);
  if (Object.keys(errors).length) {
    return { status: 400, json: { ok: false, message: '입력 내용을 확인해 주세요.', errors } };
  }

  const fields = {
    '교사명': value.name,
    '연락처': value.phone,
    '유입경로': '웹폼',
    '상태': '신규접수',
  };
  if (value.email) fields['이메일'] = value.email;
  if (value.school) fields['소속학교'] = value.school;
  if (value.level) fields['학교급'] = value.level;
  if (value.area) fields['요청영역'] = value.area;
  if (value.detail) fields['상세내용'] = value.detail;

  try {
    await createRecord(fields);
    return { status: 200, json: { ok: true } };
  } catch (e) {
    console.error('[request] save failed:', e.code || '', e.message);
    if (e.code === 'BUSY') {
      return { status: 503, headers: { 'Retry-After': '10' }, json: { ok: false, message: '접수가 몰리고 있습니다. 잠시 후 다시 시도해 주세요.' } };
    }
    return { status: 500, json: { ok: false, message: '접수 중 문제가 생겼습니다. 잠시 후 다시 시도해 주세요.' } };
  }
}

module.exports = { processRequest, validate, normalizePhone };
