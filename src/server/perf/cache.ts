import crypto from 'crypto';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  userId?: number;
  documentId?: number | null;
}

/**
 * Bounded LRU + TTL cache enforcing strict per-user key isolation.
 */
export class ScopedTtlCache<T = unknown> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private hits = 0;
  private misses = 0;

  constructor(
    public readonly name: string,
    private readonly maxEntries: number,
    private readonly defaultTtlMs: number
  ) {}

  private buildKey(rawKey: string, userId?: number): string {
    const hash = crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 32);
    return userId !== undefined ? `u:${userId}:${hash}` : `g:${hash}`;
  }

  get(rawKey: string, userId?: number): T | null {
    const key = this.buildKey(rawKey, userId);
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return null;
    }
    // Defense-in-depth: verify userId ownership matches cached record
    if (userId !== undefined && entry.userId !== userId) {
      this.misses += 1;
      return null;
    }
    // Refresh LRU position
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(
    rawKey: string,
    value: T,
    options?: { userId?: number; documentId?: number | null; ttlMs?: number }
  ): void {
    const key = this.buildKey(rawKey, options?.userId);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + (options?.ttlMs ?? this.defaultTtlMs),
      userId: options?.userId,
      documentId: options?.documentId ?? null,
    });
  }

  invalidateUser(userId: number): number {
    let removed = 0;
    const prefix = `u:${userId}:`;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  invalidateDocument(userId: number, documentId: number): number {
    let removed = 0;
    const prefix = `u:${userId}:`;
    for (const [key, entry] of Array.from(this.store.entries())) {
      if (key.startsWith(prefix) && entry.documentId === documentId) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      name: this.name,
      entries: this.store.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      hitRatePct: total === 0 ? 0 : Math.round((this.hits / total) * 1000) / 10,
    };
  }
}

// Deterministic embedding vectors are keyed solely by SHA-256(normalized text) — no private data exposure
export const embeddingCache = new ScopedTtlCache<number[]>('embeddings', 1500, 60 * 60 * 1000);
// Public live web search results (no private tenant data) — 5 minute TTL
export const webSearchCache = new ScopedTtlCache<unknown>('web_search', 200, 5 * 60 * 1000);

// Strictly tenant-isolated caches (always require userId!)
export const retrievalCache = new ScopedTtlCache<unknown>('retrieval', 400, 10 * 60 * 1000);
export const evidenceSearchCache = new ScopedTtlCache<unknown>('evidence_search', 200, 5 * 60 * 1000);
export const explanationCache = new ScopedTtlCache<unknown>('explanations', 300, 20 * 60 * 1000);
export const docMetadataCache = new ScopedTtlCache<unknown>('doc_metadata', 500, 5 * 60 * 1000);
export const dashboardCache = new ScopedTtlCache<unknown>('dashboard', 300, 15 * 1000);
export const observatoryCache = new ScopedTtlCache<unknown>('observatory', 200, 30 * 1000);

export function invalidateUserCaches(userId: number): void {
  retrievalCache.invalidateUser(userId);
  evidenceSearchCache.invalidateUser(userId);
  explanationCache.invalidateUser(userId);
  docMetadataCache.invalidateUser(userId);
  dashboardCache.invalidateUser(userId);
  observatoryCache.invalidateUser(userId);
}

export function invalidateDocumentCaches(userId: number, documentId: number): void {
  // Retrieval may span multiple docs, so clear user's retrieval & dashboard caches to stay strictly consistent
  retrievalCache.invalidateUser(userId);
  evidenceSearchCache.invalidateUser(userId);
  explanationCache.invalidateDocument(userId, documentId);
  docMetadataCache.invalidateDocument(userId, documentId);
  dashboardCache.invalidateUser(userId);
  observatoryCache.invalidateUser(userId);
}

export function getAllCacheStats() {
  const caches = [
    embeddingCache.stats(),
    webSearchCache.stats(),
    retrievalCache.stats(),
    evidenceSearchCache.stats(),
    explanationCache.stats(),
    docMetadataCache.stats(),
    dashboardCache.stats(),
    observatoryCache.stats(),
  ];
  const totalHits = caches.reduce((s, c) => s + c.hits, 0);
  const totalMisses = caches.reduce((s, c) => s + c.misses, 0);
  return {
    caches,
    overallHitRatePct:
      totalHits + totalMisses === 0
        ? 0
        : Math.round((totalHits / (totalHits + totalMisses)) * 1000) / 10,
    totalHits,
    totalMisses,
  };
}
