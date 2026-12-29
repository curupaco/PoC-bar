import crypto from 'node:crypto';

const rateLimitStore = new Map<string, { count: number; resetTime: number }>();

function rateLimit(
  ip: string,
  limit: number = 5,
  windowMs: number = 60 * 1000
): { isLimited: boolean; remaining: number; reset: number } {
  const now = Date.now();
  const record = rateLimitStore.get(ip);

  if (!record || now > record.resetTime) {
    const newRecord = { count: 1, resetTime: now + windowMs };
    rateLimitStore.set(ip, newRecord);
    return { isLimited: false, remaining: limit - 1, reset: newRecord.resetTime };
  }

  record.count += 1;
  return {
    isLimited: record.count > limit,
    remaining: Math.max(0, limit - record.count),
    reset: record.resetTime,
  };
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const ipRaw = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.socket?.remoteAddress || '127.0.0.1';
  const ip = Array.isArray(ipRaw) ? ipRaw[0] : (typeof ipRaw === 'string' ? ipRaw.split(',')[0].trim() : '127.0.0.1');
  const { isLimited, remaining, reset } = rateLimit(`verify_master:${ip}`, 5, 60 * 1000);

  res.setHeader('X-RateLimit-Limit', '5');
  res.setHeader('X-RateLimit-Remaining', String(remaining));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(reset / 1000)));

  if (isLimited) {
    return res.status(429).json({ ok: false, error: 'Muitas tentativas. Aguarde 1 minuto e tente novamente.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  const masterKey = typeof body?.masterKey === 'string' ? body.masterKey : '';

  const expected = process.env.ADMIN_MASTER_KEY || process.env.FIREBASE_PASSWORD || process.env.VITE_FIREBASE_PASSWORD || '';
  if (!expected) {
    return res.status(500).json({ ok: false, error: 'MASTER_KEY_NOT_CONFIGURED' });
  }

  const providedBuf = Buffer.from(masterKey, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  const isValid =
    providedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(providedBuf, expectedBuf);

  if (isValid) {
    return res.status(200).json({ ok: true });
  }

  return res.status(401).json({ ok: false, error: 'Chave master incorreta.' });
}
