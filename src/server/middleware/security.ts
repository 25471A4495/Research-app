import type { NextFunction, Request, Response } from 'express';

/**
 * Sets baseline HTTP security headers suitable for iframe-hosted AI Studio apps.
 * Intentionally omits X-Frame-Options so embedded preview rendering continues to work,
 * and uses same-origin-allow-popups for Cross-Origin-Opener-Policy so Google sign-in popups succeed.
 */
export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

/**
 * Strict API CORS policy: never emits wildcard Access-Control-Allow-Origin on authenticated routes.
 * Allows same-origin requests and explicitly configured APP_URL origin only.
 */
export function strictApiCorsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (!origin) {
    next();
    return;
  }

  let allowed = false;
  try {
    const parsedOrigin = new URL(origin);
    const normalizeHost = (raw: string | undefined, proto: string): string | null => {
      if (!raw) return null;
      const cleaned = raw.trim().toLowerCase();
      if (!cleaned) return null;
      if (proto === 'https:' && cleaned.endsWith(':443')) return cleaned.slice(0, -4);
      if (proto === 'http:' && cleaned.endsWith(':80')) return cleaned.slice(0, -3);
      return cleaned;
    };

    const originHost = normalizeHost(parsedOrigin.host, parsedOrigin.protocol);
    const forwardedProtoRaw = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim().toLowerCase();
    const requestProto = forwardedProtoRaw === 'https' || req.secure ? 'https:' : 'http:';

    const candidateHosts = new Set<string>();
    const forwardedHostsRaw = req.headers['x-forwarded-host'] as string | undefined;
    if (forwardedHostsRaw) {
      const firstForwarded = forwardedHostsRaw.split(',')[0]?.trim();
      const norm = normalizeHost(firstForwarded, requestProto);
      if (norm) candidateHosts.add(norm);
    }
    const rawHost = normalizeHost(req.headers.host, requestProto);
    if (rawHost) candidateHosts.add(rawHost);

    if (originHost && candidateHosts.has(originHost)) {
      allowed = true;
    }

    const appUrl = process.env.APP_URL?.trim();
    if (!allowed && appUrl && appUrl.startsWith('http')) {
      try {
        const parsedApp = new URL(appUrl);
        if (parsedOrigin.origin === parsedApp.origin) {
          allowed = true;
        }
      } catch {
        // Ignore malformed APP_URL
      }
    }

    const extraOriginsRaw = process.env.ALLOWED_ORIGINS?.trim();
    if (!allowed && extraOriginsRaw) {
      const allowedList = extraOriginsRaw
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      if (allowedList.includes(origin) || allowedList.includes(parsedOrigin.origin)) {
        allowed = true;
      }
    }
  } catch {
    allowed = false;
  }

  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Request-Id,Idempotency-Key');
    res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id,Content-Disposition');
  }

  if (req.method === 'OPTIONS') {
    res.status(allowed ? 204 : 403).end();
    return;
  }

  next();
}

interface RateBucket {
  timestamps: number[];
}

const ipBuckets = new Map<string, RateBucket>();
const GLOBAL_WINDOW_MS = 60_000;
const GLOBAL_MAX_REQUESTS = 180;

// Periodic cleanup prevents unbounded memory growth under varied client IPs
const cleanupInterval = setInterval(() => {
  const cutoff = Date.now() - GLOBAL_WINDOW_MS;
  for (const [ip, bucket] of ipBuckets.entries()) {
    const kept = bucket.timestamps.filter((t) => t > cutoff);
    if (kept.length === 0) ipBuckets.delete(ip);
    else bucket.timestamps = kept;
  }
}, 5 * 60_000);
if (typeof cleanupInterval.unref === 'function') {
  cleanupInterval.unref();
}

/**
 * Sliding-window global API rate limiter protecting against accidental floods and DoS.
 * Exempts /api/health so container readiness probes are never throttled.
 */
export function globalApiRateLimiter(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/health') {
    next();
    return;
  }

  const clientIp = (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
  const now = Date.now();
  const cutoff = now - GLOBAL_WINDOW_MS;
  const bucket = ipBuckets.get(clientIp) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

  const remaining = Math.max(0, GLOBAL_MAX_REQUESTS - bucket.timestamps.length - 1);
  res.setHeader('X-RateLimit-Limit', String(GLOBAL_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(remaining));

  if (bucket.timestamps.length >= GLOBAL_MAX_REQUESTS) {
    res.setHeader('Retry-After', '30');
    res.status(429).json({
      error: 'Too many requests. Please slow down and try again shortly.',
      retryable: true,
    });
    return;
  }

  bucket.timestamps.push(now);
  ipBuckets.set(clientIp, bucket);
  next();
}
