import 'dotenv/config';
import assert from 'node:assert/strict';
import axios from 'axios';
import compression from 'compression';
import express from 'express';
import http from 'node:http';
import { eq, sql } from 'drizzle-orm';
import { db, pool } from '../src/db/index.ts';
import { users, savedInsights, documents, documentChunks } from '../src/db/schema.ts';
import { apiRouter, getAvailableDashboardColumns, loadDashboardPayload } from '../src/server/routes.ts';
import { attachRequestContext } from '../src/server/perf/telemetry.ts';
import {
  globalApiRateLimiter,
  securityHeadersMiddleware,
  strictApiCorsMiddleware,
} from '../src/server/middleware/security.ts';
import { listProjectsForUser } from '../src/server/workspace/orchestrator.ts';

async function runTests() {
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  };

  const dashLayer = apiRouter.stack.find(
    (l) =>
      (l as { route?: { path?: string; methods?: { get?: boolean } } }).route?.path === '/dashboard' &&
      (l as { route?: { methods?: { get?: boolean } } }).route?.methods?.get
  ) as { route: { stack: Array<{ handle: express.RequestHandler }> } } | undefined;
  assert.ok(dashLayer, 'GET /dashboard handler must exist on apiRouter');
  const dashHandler = dashLayer.route.stack[0].handle;

  // Mirror the exact production middleware order from server.ts
  const app = express();
  app.set('trust proxy', 1);
  app.set('etag', false);
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);
  app.use(
    compression({
      threshold: 1024,
      filter: (req, res) => {
        const fullPath = (req.originalUrl || req.path || '').split('?')[0];
        if (fullPath === '/api' || fullPath.startsWith('/api/')) return false;
        return compression.filter(req, res);
      },
    })
  );
  app.use('/api', (req, res, next) => {
    if (req.path !== '/health') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private, no-transform');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    res.removeHeader('ETag');
    next();
  });
  app.use('/api', strictApiCorsMiddleware);
  app.use('/api', globalApiRateLimiter);
  app.use(attachRequestContext);
  app.use(express.json({ limit: '4mb' }));

  const testApiRouter = express.Router();
  testApiRouter.use((req, _res, next) => {
    const mode = req.headers['x-test-mode'];
    if (mode === 'existing') {
      (req as unknown as { dbUser?: unknown }).dbUser = {
        id: Number(req.headers['x-test-uid']),
        uid: 'test-existing',
        email: String(req.headers['x-test-email'] ?? ''),
        name: 'Existing User',
        photoUrl: null,
        role: 'researcher',
      };
    } else if (mode === 'zero') {
      (req as unknown as { dbUser?: unknown }).dbUser = {
        id: 999999,
        uid: 'test-zero',
        email: 'new-user-zero@example.com',
        name: 'New User',
        photoUrl: null,
        role: 'researcher',
      };
    }
    next();
  });
  testApiRouter.get('/dashboard', dashHandler);
  testApiRouter.get('/html-fallback', (_req, res) => {
    res.status(200).type('html').send('<!doctype html><html><body>Auth Redirect</body></html>');
  });
  testApiRouter.get('/bad-json', (_req, res) => {
    res.status(200).setHeader('Content-Type', 'application/json').send('{"stats":{"totalPapers":');
  });
  app.use('/api', testApiRouter);
  app.get('/static-probe', (_req, res) => {
    res.status(200).type('text/plain').send('NAROKA MIND '.repeat(200));
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address() as { port: number };

  const request = (path: string, headers: Record<string, string>) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port: addr.port, path, headers }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
      });
      req.on('error', reject);
    });

  try {
    const [existingUser] = await db.select().from(users).limit(1);
    assert.ok(existingUser, 'Expected at least 1 real user in database');

    await check('Existing user receives valid uncompressed 200 dashboard JSON with no ETag', async () => {
      const res = await request('/api/dashboard', {
        'x-test-mode': 'existing',
        'x-test-uid': String(existingUser.id),
        'x-test-email': existingUser.email,
        'Accept-Encoding': 'br, gzip, deflate',
        Origin: 'https://ais-dev-7w6yo7v6tdipdmsfbz5ovo-899400927585.asia-east1.run.app',
      });
      assert.equal(res.status, 200, res.body);
      assert.equal(res.headers['content-encoding'], undefined, 'API JSON must not be Brotli/gzip compressed');
      assert.equal(res.headers['etag'], undefined, 'API JSON must not emit weak ETag');
      assert.ok(
        String(res.headers['cache-control'] ?? '').includes('no-store'),
        'API JSON must set Cache-Control: no-store'
      );
      assert.ok(
        String(res.headers['cache-control'] ?? '').includes('no-transform'),
        'API JSON must set no-transform'
      );
      assert.ok(res.headers['x-request-id'], 'X-Request-Id header must be present');

      const data = JSON.parse(res.body);
      assert.equal(typeof data.stats.totalPapers, 'number');
      assert.equal(typeof data.stats.analyzedPapers, 'number');
      assert.equal(typeof data.stats.activeProjects, 'number');
      assert.equal(typeof data.stats.totalProjects, 'number');
      assert.equal(typeof data.stats.archivedProjects, 'number');
      assert.equal(typeof data.stats.savedInsights, 'number');
      assert.equal(typeof data.stats.researchGaps, 'number');
      assert.equal(typeof data.stats.verifiedGaps, 'number');
      assert.equal(typeof data.stats.averageMastery, 'number');
      assert.ok(Array.isArray(data.topTopics));
      assert.ok(Array.isArray(data.publicationsByYear));
      assert.ok(Array.isArray(data.recentPapers));
      assert.ok(Array.isArray(data.recentInsights));
      assert.ok(Array.isArray(data.recentActivities));
      assert.ok(data.stats.totalPapers >= 3, 'Expected existing user real papers');
      for (const p of data.recentPapers) {
        assert.equal('storedFilename' in p, false, 'storedFilename must never leak to client');
        assert.ok(Array.isArray(p.authors));
        assert.ok(Array.isArray(p.topics));
      }
    });

    await check('Conditional If-None-Match never returns 304 on /api/dashboard', async () => {
      const res = await request('/api/dashboard', {
        'x-test-mode': 'existing',
        'x-test-uid': String(existingUser.id),
        'x-test-email': existingUser.email,
        'If-None-Match': 'W/"2188-T2zhccDOyEfL/i5JR20cwQr4iNc"',
      });
      assert.equal(res.status, 200);
      const data = JSON.parse(res.body);
      assert.equal(typeof data.stats.totalPapers, 'number');
    });

    await check('Static non-API routes still receive compression', async () => {
      const res = await request('/static-probe', { 'Accept-Encoding': 'br, gzip' });
      assert.equal(res.status, 200);
      assert.ok(
        res.headers['content-encoding'] === 'br' || res.headers['content-encoding'] === 'gzip',
        'Expected non-API static response to remain compressed'
      );
    });

    await check('Strict axios JSON parsing rejects truncated JSON and HTML fallbacks', async () => {
      const client = axios.create({
        baseURL: `http://127.0.0.1:${addr.port}/api`,
        responseType: 'json',
        headers: { Accept: 'application/json' },
        transitional: {
          silentJSONParsing: false,
          forcedJSONParsing: true,
          clarifyTimeoutError: true,
        },
      });
      await assert.rejects(
        () => client.get('/bad-json'),
        /JSON|Expected|Unexpected/i,
        'Truncated JSON must reject instead of silently resolving as string'
      );
      await assert.rejects(
        () => client.get('/html-fallback'),
        /JSON|Unexpected/i,
        'HTML fallback with responseType json must reject under strict parsing'
      );
    });

    await check('Newly registered zero-data user receives valid empty dashboard with strict isolation', async () => {
      const res = await request('/api/dashboard', { 'x-test-mode': 'zero' });
      assert.equal(res.status, 200, res.body);
      const data = JSON.parse(res.body);
      assert.equal(data.stats.totalPapers, 0);
      assert.equal(data.stats.analyzedPapers, 0);
      assert.equal(data.stats.activeProjects, 0);
      assert.equal(data.stats.totalProjects, 0);
      assert.equal(data.stats.archivedProjects, 0);
      assert.equal(data.stats.savedInsights, 0);
      assert.equal(data.stats.comparisons, 0);
      assert.equal(data.stats.researchGaps, 0);
      assert.equal(data.stats.verifiedGaps, 0);
      assert.equal(data.stats.averageMastery, 0);
      assert.equal(data.topTopics.length, 0);
      assert.equal(data.publicationsByYear.length, 0);
      assert.equal(data.recentPapers.length, 0);
      assert.equal(data.recentInsights.length, 0);
      assert.equal(data.recentActivities.length, 0);
    });

    await check('Missing req.dbUser returns 401 instead of 500 TypeError', async () => {
      const res = await request('/api/dashboard', { 'x-test-mode': 'missing' });
      assert.equal(res.status, 401);
      const data = JSON.parse(res.body);
      assert.ok(data.requestId);
    });

    await check('Empty email never matches empty collaborator email on workspace projects', async () => {
      const [inserted] = await db
        .insert(savedInsights)
        .values({
          userId: existingUser.id,
          documentId: null,
          title: 'Isolation Probe',
          category: 'ws_project',
          sourceRef: 'iso-probe-dashboard',
          content: JSON.stringify({
            id: 'iso-probe-dashboard',
            ownerUserId: existingUser.id,
            title: 'Isolation Probe',
            description: '',
            objectives: [],
            domains: [],
            documentIds: [],
            status: 'active',
            deadline: null,
            collaborators: [{ userId: null, email: '', role: 'viewer', status: 'active' }],
            comments: [],
            activity: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          }),
        })
        .returning({ id: savedInsights.id });
      try {
        const leaked = await listProjectsForUser(999999, '');
        assert.equal(
          leaked.some((p) => p.id === 'iso-probe-dashboard'),
          false,
          'Empty email must never grant collaborator access'
        );
      } finally {
        await db.delete(savedInsights).where(eq(savedInsights.id, inserted.id));
      }
    });

    await check('Malformed legacy workspace project/milestone rows never crash GET /api/dashboard', async () => {
      const probeRows = await db
        .insert(savedInsights)
        .values([
          {
            userId: existingUser.id,
            documentId: null,
            title: 'Malformed Missing Collaborators',
            category: 'ws_project',
            sourceRef: 'malformed-probe-1',
            content: JSON.stringify({ id: 'malformed-probe-1', ownerUserId: existingUser.id + 999, status: 'active' }),
          },
          {
            userId: existingUser.id,
            documentId: null,
            title: 'Malformed Null Collaborator',
            category: 'ws_project',
            sourceRef: 'malformed-probe-2',
            content: JSON.stringify({
              id: 'malformed-probe-2',
              ownerUserId: existingUser.id + 999,
              status: 'active',
              collaborators: [null, { userId: null, email: 123, role: 'viewer', status: 'active' }],
            }),
          },
          {
            userId: existingUser.id,
            documentId: null,
            title: 'Malformed Primitive JSON',
            category: 'ws_project',
            sourceRef: 'malformed-probe-3',
            content: JSON.stringify('not-an-object'),
          },
          {
            userId: existingUser.id,
            documentId: null,
            title: 'Malformed Milestone',
            category: 'ws_milestone',
            sourceRef: 'malformed-probe-m1',
            content: JSON.stringify(null),
          },
        ])
        .returning({ id: savedInsights.id });
      try {
        const res = await request('/api/dashboard?refresh=1', {
          'x-test-mode': 'existing',
          'x-test-uid': String(existingUser.id),
          'x-test-email': existingUser.email,
        });
        assert.equal(res.status, 200, `Malformed ws_project rows must not cause 500: ${res.body}`);
        const data = JSON.parse(res.body);
        assert.equal(data.stats.totalProjects, 0, 'Malformed foreign projects must not match current user');
      } finally {
        for (const row of probeRows) {
          await db.delete(savedInsights).where(eq(savedInsights.id, row.id));
        }
      }
    });

    await check('Concurrent burst (n=15) succeeds without exhausting DB pool', async () => {
      const results = await Promise.all(
        Array.from({ length: 15 }, () =>
          request('/api/dashboard', {
            'x-test-mode': 'existing',
            'x-test-uid': String(existingUser.id),
            'x-test-email': existingUser.email,
            'Accept-Encoding': 'br, gzip',
          })
        )
      );
      const non200 = results.filter((r) => r.status !== 200);
      assert.equal(non200.length, 0, `Unexpected non-200 responses: ${non200[0]?.body}`);
      const compressed = results.filter((r) => r.headers['content-encoding']);
      assert.equal(compressed.length, 0, 'API responses must never be compressed');
    });

    await check('Cached dashboard serves rapidly with strict per-user isolation', async () => {
      const t0 = Date.now();
      const warm = await request('/api/dashboard', {
        'x-test-mode': 'existing',
        'x-test-uid': String(existingUser.id),
        'x-test-email': existingUser.email,
      });
      const elapsedMs = Date.now() - t0;
      assert.equal(warm.status, 200);
      assert.ok(elapsedMs < 150, `Expected warm cached dashboard <150ms, got ${elapsedMs}ms`);
      const warmData = JSON.parse(warm.body);
      assert.ok(warmData.stats.totalPapers >= 3);

      const isolated = await request('/api/dashboard', { 'x-test-mode': 'zero' });
      assert.equal(isolated.status, 200);
      const isolatedData = JSON.parse(isolated.body);
      assert.equal(isolatedData.stats.totalPapers, 0, 'Cached data must never leak across users');
    });

    await check('Timeout errors fail over immediately without same-model retry spiral', async () => {
      const { isRetryableError, isTimeoutError, markModelTransientTimeout, isModelQuotaExhausted } =
        await import('../src/server/perf/resilience.ts');
      const timeoutErr = new Error('Timeout after 30000ms during text:normal_explanation:gemini-helium');
      assert.equal(isTimeoutError(timeoutErr), true);
      assert.equal(isRetryableError(timeoutErr), false, 'Timeout must not retry on the same slow model');
      assert.equal(isRetryableError(new Error('503 Service Unavailable')), true);
      markModelTransientTimeout('__test_timeout_probe__');
      assert.equal(isModelQuotaExhausted('__test_timeout_probe__'), true);
    });

    await check('Schema-aware dashboard works when an optional column is missing in DB', async () => {
      const fullCols = await getAvailableDashboardColumns(true);
      const withoutDiscipline = new Set(fullCols);
      withoutDiscipline.delete('documents.primary_discipline');
      const p1 = await loadDashboardPayload(existingUser.id, existingUser.email, withoutDiscipline);
      assert.equal(p1.stats.totalPapers >= 3, true);
      assert.equal('primaryDiscipline' in p1.recentPapers[0], false);
      assert.equal(p1.stats.researchGaps >= 1, true);

      const withoutGapStatus = new Set(fullCols);
      withoutGapStatus.delete('research_gaps.verification_status');
      const p2 = await loadDashboardPayload(existingUser.id, existingUser.email, withoutGapStatus);
      assert.equal(p2.stats.researchGaps, p1.stats.researchGaps);
      assert.equal(p2.stats.verifiedGaps, 0);

      const withoutSourceRef = new Set(fullCols);
      withoutSourceRef.delete('saved_insights.source_ref');
      const p3 = await loadDashboardPayload(existingUser.id, existingUser.email, withoutSourceRef);
      assert.equal(p3.stats.totalPapers, p1.stats.totalPapers);
    });

    await check('DB baseline and 100% child embedding coverage remain intact', async () => {
      const [u] = await db.select({ c: sql<number>`count(*)::int` }).from(users);
      const [d] = await db.select({ c: sql<number>`count(*)::int` }).from(documents);
      const [ch] = await db.select({ c: sql<number>`count(*)::int` }).from(documentChunks);
      const embRes = await db.execute(sql`
        SELECT count(*)::int AS total, count(embedding)::int AS json_emb, count(embedding_vector)::int AS pgvec_emb
        FROM document_chunks WHERE chunk_level = 'child'
      `);
      const emb = embRes.rows[0] as { total: number; json_emb: number; pgvec_emb: number };
      assert.equal(u.c, 1);
      assert.equal(d.c, 3);
      assert.ok(ch.c >= 150, `Expected at least 150 chunks, got ${ch.c}`);
      assert.equal(emb.json_emb, emb.total, 'All child chunks should have JSON embeddings');
      assert.equal(emb.pgvec_emb, emb.total, 'All child chunks should have pgvector embeddings');
    });

    console.log(`\nALL ${passed} DASHBOARD ANALYTICS TESTS PASSED | DB baseline intact | 100% embeddings`);
  } finally {
    server.close();
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('DASHBOARD TESTS FAILED:', err);
  process.exit(1);
});
