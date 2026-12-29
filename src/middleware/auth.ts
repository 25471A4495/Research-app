import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db, mapDbError } from '../db/index.ts';
import { userProfiles, users } from '../db/schema.ts';
import { recordTelemetry, setTraceUserId } from '../server/perf/telemetry.ts';

interface CachedDbUser {
  id: number;
  uid: string;
  email: string;
  name: string;
  photoUrl: string | null;
  role: string;
  expiresAt: number;
}
const userSyncCache = new Map<string, CachedDbUser>();
const pendingUserSyncs = new Map<string, Promise<CachedDbUser>>();
const USER_SYNC_TTL_MS = 5 * 60_000;

export function invalidateUserSyncCache(uid?: string): void {
  if (uid) {
    userSyncCache.delete(uid);
    pendingUserSyncs.delete(uid);
  } else {
    userSyncCache.clear();
    pendingUserSyncs.clear();
  }
}

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
  dbUser?: {
    id: number;
    uid: string;
    email: string;
    name: string;
    photoUrl: string | null;
    role: string;
  };
}

class UserSyncDatabaseError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'UserSyncDatabaseError';
    this.cause = cause;
  }
}

export async function upsertUserAndProfile(decoded: DecodedIdToken) {
  const cached = userSyncCache.get(decoded.uid);
  if (cached && Date.now() < cached.expiresAt) {
    return cached;
  }

  // Coalesce concurrent requests for the same user into a single DB sync
  const inflight = pendingUserSyncs.get(decoded.uid);
  if (inflight) {
    return inflight;
  }

  const email = decoded.email ?? `${decoded.uid}@users.local`;
  const name = decoded.name ?? (email.split('@')[0] || 'Researcher');
  const photoUrl = decoded.picture ?? null;
  const dbStart = Date.now();

  const syncPromise = (async (): Promise<CachedDbUser> => {
    try {
      // Fast read-first path avoids write locks when email/photoUrl haven't changed
      const [existingUser] = await db
        .select({
          id: users.id,
          uid: users.uid,
          email: users.email,
          name: users.name,
          photoUrl: users.photoUrl,
          role: users.role,
        })
        .from(users)
        .where(eq(users.uid, decoded.uid))
        .limit(1);

      let user = existingUser;
      if (!user || user.email !== email || user.photoUrl !== photoUrl) {
        user = await db.transaction(async (tx) => {
          const [upserted] = await tx
            .insert(users)
            .values({
              uid: decoded.uid,
              email,
              name,
              photoUrl,
            })
            .onConflictDoUpdate({
              target: users.uid,
              set: {
                email,
                photoUrl,
                updatedAt: new Date(),
              },
            })
            .returning();

          const existingProfile = await tx
            .select({ id: userProfiles.id })
            .from(userProfiles)
            .where(eq(userProfiles.userId, upserted.id))
            .limit(1);

          if (existingProfile.length === 0) {
            await tx
              .insert(userProfiles)
              .values({
                userId: upserted.id,
                displayName: name,
              })
              .onConflictDoNothing({ target: userProfiles.userId });
          }

          return upserted;
        });
      }

      const synced: CachedDbUser = {
        id: user.id,
        uid: user.uid,
        email: user.email,
        name: user.name,
        photoUrl: user.photoUrl,
        role: user.role,
        expiresAt: Date.now() + USER_SYNC_TTL_MS,
      };
      userSyncCache.set(decoded.uid, synced);
      recordTelemetry({
        category: 'db',
        operation: 'auth_user_sync',
        latencyMs: Date.now() - dbStart,
        userId: user.id,
        cacheHit: Boolean(existingUser && existingUser.email === email && existingUser.photoUrl === photoUrl),
        status: 'ok',
      });
      return synced;
    } catch (error) {
      userSyncCache.delete(decoded.uid);
      console.error('[auth] Database user sync error:', {
        uid: decoded.uid,
        code: (error as { code?: string })?.code ?? null,
        message: error instanceof Error ? error.message : String(error),
      });
      throw new UserSyncDatabaseError('Unable to synchronize user account with database.', error);
    } finally {
      pendingUserSyncs.delete(decoded.uid);
    }
  })();

  pendingUserSyncs.set(decoded.uid, syncPromise);
  return syncPromise;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing bearer token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty token' });
    return;
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch (error) {
    console.error('[auth] Firebase token verification failed:', {
      code: (error as { code?: string })?.code ?? null,
      message: error instanceof Error ? error.message : String(error),
    });
    res.status(401).json({ error: 'Unauthorized: Invalid or expired session token' });
    return;
  }

  req.firebaseUser = decoded;

  try {
    req.dbUser = await upsertUserAndProfile(decoded);
    setTraceUserId(req.dbUser.id);
    next();
  } catch (error) {
    const mapped = mapDbError(
      error instanceof UserSyncDatabaseError ? error.cause : error,
      'Database is temporarily unavailable while verifying your account. Please retry.'
    );
    res.status(mapped.status >= 500 ? 503 : mapped.status).json({
      error: mapped.message,
      retryable: mapped.retryable,
    });
  }
};
