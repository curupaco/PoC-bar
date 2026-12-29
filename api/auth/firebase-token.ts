const rateLimitStore = new Map<string, { count: number; resetTime: number }>();

function rateLimit(
  ip: string,
  limit: number = 30,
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
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const ipRaw = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.socket?.remoteAddress || '127.0.0.1';
  const ip = Array.isArray(ipRaw) ? ipRaw[0] : (typeof ipRaw === 'string' ? ipRaw.split(',')[0].trim() : '127.0.0.1');
  const { isLimited, remaining, reset } = rateLimit(`fb_token:${ip}`, 30, 60 * 1000);

  res.setHeader('X-RateLimit-Limit', '30');
  res.setHeader('X-RateLimit-Remaining', String(remaining));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(reset / 1000)));

  if (isLimited) {
    return res.status(429).json({ error: 'Excesso de requisições. Tente novamente em instantes.' });
  }

  const apiKey = process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || '';
  const email = process.env.FIREBASE_EMAIL || process.env.VITE_FIREBASE_EMAIL || '';
  const password = process.env.FIREBASE_PASSWORD || process.env.VITE_FIREBASE_PASSWORD || '';

  const missing: string[] = [];
  if (!apiKey) missing.push('FIREBASE_API_KEY');
  if (!email) missing.push('FIREBASE_EMAIL');
  if (!password) missing.push('FIREBASE_PASSWORD');

  if (missing.length > 0) {
    return res.status(500).json({ error: 'FIREBASE_ENV_MISSING', missing });
  }

  try {
    const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });

    const data = await response.json();

    if (response.ok && data.idToken) {
      return res.status(200).json({
        idToken: data.idToken,
        refreshToken: data.refreshToken,
        expiresIn: data.expiresIn
      });
    }

    return res.status(response.status || 401).json({
      error: data?.error?.message || 'FIREBASE_AUTH_FAILED'
    });
  } catch (e: any) {
    return res.status(500).json({ error: e?.message || 'FIREBASE_AUTH_NETWORK_ERROR' });
  }
}
