export type BreakerState = 'closed' | 'open' | 'half_open';

export class CircuitBreaker {
  private state: BreakerState = 'closed';
  private failures = 0;
  private openedAt = 0;
  private successesInHalfOpen = 0;

  constructor(
    public readonly name: string,
    private readonly failureThreshold = 5,
    private readonly cooldownMs = 30_000
  ) {}

  canExecute(): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      if (Date.now() - this.openedAt >= this.cooldownMs) {
        this.state = 'half_open';
        this.successesInHalfOpen = 0;
        return true;
      }
      return false;
    }
    return true;
  }

  recordSuccess(): void {
    if (this.state === 'half_open') {
      this.successesInHalfOpen += 1;
      if (this.successesInHalfOpen >= 2) {
        this.state = 'closed';
        this.failures = 0;
      }
    } else {
      this.failures = 0;
    }
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.state === 'half_open' || this.failures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = Date.now();
    }
  }

  snapshot() {
    return {
      name: this.name,
      state: this.state,
      failures: this.failures,
      cooldownRemainingMs:
        this.state === 'open' ? Math.max(0, this.cooldownMs - (Date.now() - this.openedAt)) : 0,
    };
  }
}

export const geminiCircuitBreaker = new CircuitBreaker('gemini_primary', 5, 30_000);

const modelCircuitBreakers = new Map<string, CircuitBreaker>();
export function getModelCircuitBreaker(model: string): CircuitBreaker {
  let breaker = modelCircuitBreakers.get(model);
  if (!breaker) {
    breaker = new CircuitBreaker(`gemini:${model}`, 4, 30_000);
    modelCircuitBreakers.set(model, breaker);
  }
  return breaker;
}

const modelQuotaCooldownUntil = new Map<string, number>();

export function parseRetryAfterMs(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const mins = Number(match[2] ?? 0);
  const secs = Number(match[3] ?? 0);
  const totalMs = (hours * 3600 + mins * 60 + secs) * 1000;
  return totalMs > 0 ? totalMs : null;
}

export function isRateLimitError(err: unknown): boolean {
  if (!err) return false;
  const status = (err as { status?: number; code?: number; statusCode?: number })?.status
    ?? (err as { status?: number; code?: number; statusCode?: number })?.statusCode
    ?? (err as { status?: number; code?: number; statusCode?: number })?.code;
  if (status === 429) return true;
  const name = err instanceof Error ? err.name : '';
  if (name === 'RateLimitError') return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('too_many_requests') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit')
  );
}

/**
 * Returns true when a 429 indicates a daily or long-window quota exhaustion
 * where short exponential backoff retries cannot succeed.
 */
export function isDailyQuotaError(err: unknown): boolean {
  if (!isRateLimitError(err)) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes('per day') ||
    msg.includes('requests per day') ||
    msg.includes('daily') ||
    msg.includes('quota exceeded') ||
    msg.includes('exceeded your current quota') ||
    msg.includes('check your plan and billing')
  ) {
    return true;
  }
  const retryMs = parseRetryAfterMs(err);
  return retryMs !== null && retryMs > 60_000;
}

export function markModelQuotaExhausted(model: string, err: unknown): void {
  const parsedMs = parseRetryAfterMs(err);
  // Cap in-memory cooldown at 30 minutes so a tier upgrade or quota reset takes effect promptly.
  const cooldownMs = parsedMs ? Math.min(Math.max(parsedMs, 60_000), 30 * 60_000) : 15 * 60_000;
  modelQuotaCooldownUntil.set(model, Date.now() + cooldownMs);
}

export function isTimeoutError(err: unknown): boolean {
  if (!err) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('timeout after') ||
    msg.includes('etimedout') ||
    msg.includes('timed out') ||
    msg.includes('deadline exceeded')
  );
}

/**
 * 30-second cooldown after a timeout so a brief network blip fails over
 * without stranding subsequent requests on a fallback model for 5 minutes.
 */
export function markModelTransientTimeout(model: string): void {
  const existing = modelQuotaCooldownUntil.get(model) ?? 0;
  const target = Date.now() + 30_000;
  if (target > existing) {
    modelQuotaCooldownUntil.set(model, target);
  }
}

export function isModelQuotaExhausted(model: string): boolean {
  const until = modelQuotaCooldownUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelQuotaCooldownUntil.delete(model);
    return false;
  }
  return true;
}

export function getModelQuotaCooldowns(): Record<string, number> {
  const now = Date.now();
  const out: Record<string, number> = {};
  for (const [model, until] of modelQuotaCooldownUntil.entries()) {
    if (until > now) {
      out[model] = Math.max(0, until - now);
    } else {
      modelQuotaCooldownUntil.delete(model);
    }
  }
  return out;
}

const PERMANENT_PG_CODES = new Set([
  '42703', // undefined_column
  '42P01', // undefined_table
  '42601', // syntax_error
  '42501', // insufficient_privilege
  '42883', // undefined_function
  '22P02', // invalid_text_representation
  '22021', // character_not_in_repertoire (e.g. NUL byte)
  '22001', // string_data_right_truncation
  '23502', // not_null_violation
  '23503', // foreign_key_violation
  '23505', // unique_violation
]);

function extractNestedSqlstate(err: unknown): string | null {
  let current: unknown = err;
  const visited = new Set<unknown>();
  for (let i = 0; i < 6 && current && typeof current === 'object'; i++) {
    if (visited.has(current)) break;
    visited.add(current);
    const rec = current as Record<string, unknown>;
    if (typeof rec['code'] === 'string' && PERMANENT_PG_CODES.has(rec['code'])) {
      return rec['code'];
    }
    current = rec['cause'];
  }
  return null;
}

export function isRetryableError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error && err.name === 'AbortError') return false;
  // Never retry permanent PostgreSQL schema or constraint errors.
  if (extractNestedSqlstate(err)) return false;
  // Never retry daily quota exhaustion or timeouts on the same model — fail over immediately.
  if (isDailyQuotaError(err) || isTimeoutError(err)) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  // Never retry non-recoverable client/auth/model/schema errors
  if (
    msg.includes('api_key_invalid') ||
    msg.includes('permission_denied') ||
    msg.includes('invalid_argument') ||
    msg.includes('not_found') ||
    msg.includes('sqlstate=42703') ||
    msg.includes('sqlstate=42p01') ||
    msg.includes('sqlstate=42501') ||
    msg.includes('sqlstate=22p02') ||
    msg.includes('sqlstate=23502') ||
    msg.includes('sqlstate=23503') ||
    msg.includes('does not exist') ||
    msg.includes('400') ||
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('404') ||
    msg.includes('gemini_api_key is not configured')
  ) {
    return false;
  }
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('econnreset') ||
    msg.includes('network')
  );
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label = 'operation'
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timeout after ${timeoutMs}ms during ${label}`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options?: {
    maxRetries?: number;
    baseDelayMs?: number;
    signal?: AbortSignal;
  }
): Promise<T> {
  const maxRetries = options?.maxRetries ?? 2;
  const baseDelayMs = options?.baseDelayMs ?? 350;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options?.signal?.aborted) {
      const abortErr = new Error('Request cancelled by client.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries || !isRetryableError(err)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 150);
      const delay = baseDelayMs * Math.pow(2, attempt) + jitter;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}
