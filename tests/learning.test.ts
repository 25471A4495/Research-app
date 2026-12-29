import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { documentChunks, documents, savedInsights, users } from '../src/db/schema.ts';
import { AdaptiveLearningEngine } from '../src/server/learning/adaptiveService.ts';
import {
  createLearningSession,
  deleteLearningSession,
  getLearnerProfile,
  getLearningSession,
  listLearningSessions,
  saveLearningOutputToWorkspaceNotes,
  updateLearnerProfile,
  updateSessionSettings,
} from '../src/server/learning/orchestrator.ts';
import { ADAPTIVE_LEVEL_CONTRACTS } from '../src/server/learning/types.ts';
import { listNotes } from '../src/server/workspace/orchestrator.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    throw err;
  }
}

async function main() {
  console.log('=== NAROKA MIND Stage 7 Adaptive Learning Ecosystem Test Suite ===\n');

  const [{ cnt: preUsers }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
  const [{ cnt: preDocs }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documents);
  const [{ cnt: preChunks }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documentChunks);

  const runTag = crypto.randomBytes(4).toString('hex');
  const [userA] = await db
    .insert(users)
    .values({ uid: `test-lrn-a-${runTag}`, email: `lrn-a-${runTag}@test.local`, name: 'Learner A', role: 'researcher' })
    .returning();
  const [userB] = await db
    .insert(users)
    .values({ uid: `test-lrn-b-${runTag}`, email: `lrn-b-${runTag}@test.local`, name: 'Learner B', role: 'researcher' })
    .returning();

  try {
    await test('Adaptive Engine: defines distinct Beginner, Intermediate, and Advanced rubrics', () => {
      assert.ok(ADAPTIVE_LEVEL_CONTRACTS.beginner.traits.length >= 4);
      assert.ok(ADAPTIVE_LEVEL_CONTRACTS.intermediate.traits.length >= 4);
      assert.ok(ADAPTIVE_LEVEL_CONTRACTS.advanced.traits.length >= 5);

      const beg = AdaptiveLearningEngine.buildLevelRubric('beginner');
      const mid = AdaptiveLearningEngine.buildLevelRubric('intermediate');
      const adv = AdaptiveLearningEngine.buildLevelRubric('advanced');
      assert.ok(beg.includes('BEGINNER') && beg.includes('everyday'));
      assert.ok(mid.includes('INTERMEDIATE') && mid.includes('technical terminology'));
      assert.ok(adv.includes('ADVANCED') && adv.includes('limitations'));
    });

    await test('Adaptive Engine: resolves effective level strictly without inferring from domain', () => {
      assert.equal(AdaptiveLearningEngine.resolveEffectiveLevel({}), 'beginner');
      assert.equal(AdaptiveLearningEngine.resolveEffectiveLevel({ profileLevel: 'intermediate' }), 'intermediate');
      assert.equal(
        AdaptiveLearningEngine.resolveEffectiveLevel({ profileLevel: 'intermediate', sessionLevel: 'advanced' }),
        'advanced'
      );
      assert.equal(
        AdaptiveLearningEngine.resolveEffectiveLevel({
          profileLevel: 'advanced',
          sessionLevel: 'advanced',
          requestedLevel: 'beginner',
        }),
        'beginner'
      );
    });

    await test('Multilingual & Discipline Framing: reuses UnderstandX registry and health safety notice', () => {
      const enInst = AdaptiveLearningEngine.buildLanguageInstruction('en', 'native');
      assert.ok(enInst.includes('English'));
      const teMix = AdaptiveLearningEngine.buildLanguageInstruction('te', 'mixed');
      assert.ok(teMix.includes('Telugu') && teMix.toLowerCase().includes('code-switched'));
      const hiRom = AdaptiveLearningEngine.buildLanguageInstruction('hi', 'transliteration');
      assert.ok(hiRom.includes('Hindi') && hiRom.toLowerCase().includes('transliteration'));

      assert.ok(AdaptiveLearningEngine.getHealthSafetyNotice('medicine_healthcare')?.includes('NOT medical advice'));
      assert.equal(AdaptiveLearningEngine.getHealthSafetyNotice('computer_science'), null);
    });

    await test('Isolated Session Context: keeps history bounded & strictly scoped to single session', () => {
      const blockA = AdaptiveLearningEngine.buildIsolatedHistoryBlock([
        { role: 'user', content: 'Topic Alpha: Fourier transforms', knowledgeLevel: 'beginner' },
      ]);
      const blockB = AdaptiveLearningEngine.buildIsolatedHistoryBlock([
        { role: 'user', content: 'Topic Beta: CRISPR editing', knowledgeLevel: 'advanced' },
      ]);
      assert.ok(blockA.includes('Fourier') && !blockA.includes('CRISPR'));
      assert.ok(blockB.includes('CRISPR') && !blockB.includes('Fourier'));
      assert.ok(AdaptiveLearningEngine.buildIsolatedHistoryBlock([]).includes('isolated'));
    });

    await test('Learner Profile: changing academicDomain NEVER alters knowledgeLevel', async () => {
      const p1 = await updateLearnerProfile({
        userId: userA.id,
        knowledgeLevel: 'beginner',
        academicDomain: 'computer_science',
        preferredLanguage: 'te',
        scriptMode: 'mixed',
      });
      assert.equal(p1.knowledgeLevel, 'beginner');

      // Switch academic domain — level MUST remain beginner
      const p2 = await updateLearnerProfile({
        userId: userA.id,
        academicDomain: 'artificial_intelligence',
      });
      assert.equal(p2.academicDomain, 'artificial_intelligence');
      assert.equal(p2.knowledgeLevel, 'beginner', 'Changing academic branch must never infer or change level');
      assert.equal(p2.preferredLanguage, 'te');

      // User can explicitly change level anytime
      const p3 = await updateLearnerProfile({ userId: userA.id, knowledgeLevel: 'advanced' });
      assert.equal(p3.knowledgeLevel, 'advanced');

      // User B sees completely isolated default profile
      const profileB = await getLearnerProfile(userB.id);
      assert.equal(profileB.knowledgeLevel, 'beginner');
      assert.equal(profileB.preferredLanguage, 'en');
    });

    await test('Sessions Persistence, Mid-Session Level Switching & User Isolation', async () => {
      const s1 = await createLearningSession({
        userId: userA.id,
        title: `Thermodynamics ${runTag}`,
        knowledgeLevel: 'beginner',
        disciplineId: 'physics',
        language: 'en',
      });
      const s2 = await createLearningSession({
        userId: userA.id,
        title: `Pharmacology ${runTag}`,
        knowledgeLevel: 'advanced',
        disciplineId: 'pharmacy_pharmaceutical_sciences',
        language: 'es',
      });

      const listA = await listLearningSessions(userA.id);
      assert.equal(listA.length, 2);
      assert.notEqual(s1.id, s2.id);

      // Switch s1 level mid-session without touching s2
      const switched = await updateSessionSettings({
        userId: userA.id,
        sessionId: s1.id,
        knowledgeLevel: 'intermediate',
        language: 'hi',
        scriptMode: 'transliteration',
      });
      assert.equal(switched.knowledgeLevel, 'intermediate');
      assert.equal(switched.language, 'hi');
      assert.equal((await getLearningSession(userA.id, s2.id))?.knowledgeLevel, 'advanced');

      // Strict isolation: User B cannot view, switch, or delete User A's sessions
      assert.equal((await listLearningSessions(userB.id)).length, 0);
      assert.equal(await getLearningSession(userB.id, s1.id), null);
      await assert.rejects(
        () => updateSessionSettings({ userId: userB.id, sessionId: s1.id, knowledgeLevel: 'advanced' }),
        /not found or access denied/
      );
      assert.equal(await deleteLearningSession(userB.id, s1.id), false);

      // Owner can delete cleanly
      assert.equal(await deleteLearningSession(userA.id, s2.id), true);
      assert.equal((await listLearningSessions(userA.id)).length, 1);
    });

    await test('Workspace Integration: saves learning outputs directly to Stage 6 Notes with isolation', async () => {
      const note = await saveLearningOutputToWorkspaceNotes({
        userId: userA.id,
        title: `Simplified Concept ${runTag}`,
        content: 'Step-by-step adaptive breakdown saved directly into Research Studio notes.',
      });
      const notesA = await listNotes(userA.id, { q: runTag });
      assert.equal(notesA.length, 1);
      assert.equal(notesA[0].id, note.id);
      assert.equal((await listNotes(userB.id, { q: runTag })).length, 0);
    });
  } finally {
    await db.delete(savedInsights).where(eq(savedInsights.userId, userA.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, userB.id));
    await db.delete(users).where(eq(users.id, userA.id));
    await db.delete(users).where(eq(users.id, userB.id));
  }

  const [{ cnt: postUsers }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
  const [{ cnt: postDocs }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documents);
  const [{ cnt: postChunks }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documentChunks);

  assert.equal(postUsers, preUsers, `users drifted: ${preUsers} -> ${postUsers}`);
  assert.equal(postDocs, preDocs, `documents drifted: ${preDocs} -> ${postDocs}`);
  assert.equal(postChunks, preChunks, `chunks drifted: ${preChunks} -> ${postChunks}`);

  console.log(`\nALL ${passed} TESTS PASSED | DB baseline intact: users=${postUsers}, documents=${postDocs}, chunks=${postChunks}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('\nTEST SUITE FAILED:', err);
  process.exit(1);
});
