import {
  CriticOutputSchema,
  ResearcherOutputSchema,
  WriterOutputSchema,
  type ValidatedArticleClaim,
  type ValidatedCriticDecision,
  type ValidatedEvidenceItem,
  type ValidatedResearcherResult,
  type ValidatedWriterDraft,
} from './types.ts';
import type { ArticleCriticIssue } from '../../db/schema.ts';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'been', 'have', 'has', 'had', 'not', 'but', 'can', 'will', 'would', 'could',
  'should', 'into', 'over', 'under', 'more', 'most', 'some', 'such', 'than',
  'then', 'they', 'their', 'there', 'these', 'those', 'when', 'where', 'which',
  'while', 'about', 'also', 'between', 'both', 'each', 'only', 'other', 'after',
  'before', 'during', 'through', 'using', 'used', 'show', 'shows', 'shown',
  'based', 'study', 'research', 'notes', 'paper', 'article', 'found', 'may',
  'might', 'its', 'our', 'your', 'per', 'via', 'all', 'any', 'one', 'two',
]);

const SENSITIVE_KEY_PATTERN = /api[-_]?key|token|authorization|password|secret|cookie|credential|private[-_]?key/i;

export function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function normalizeTextForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^a-z0-9%.\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractSignificantTokens(text: string): Set<string> {
  const normalized = normalizeTextForMatch(text);
  const tokens = new Set<string>();
  for (const part of normalized.split(' ')) {
    if (!part) continue;
    // Always preserve numbers/percentages/short scientific abbreviations
    if (/\d/.test(part) || (part.length >= 3 && !STOP_WORDS.has(part))) {
      tokens.add(part.replace(/\.+$/g, ''));
    }
  }
  return tokens;
}

export function computeTokenOverlap(claimText: string, evidenceText: string): number {
  const claimTokens = extractSignificantTokens(claimText);
  if (claimTokens.size === 0) return 0;
  const evTokens = extractSignificantTokens(evidenceText);
  if (evTokens.size === 0) return 0;

  let matches = 0;
  for (const tok of claimTokens) {
    if (evTokens.has(tok)) {
      matches += 1;
    } else if (tok.length >= 5) {
      // Prefix stem match (e.g., "reduced" ~ "reduction", "patients" ~ "patient")
      const stem = tok.slice(0, 5);
      for (const evTok of evTokens) {
        if (evTok.startsWith(stem)) {
          matches += 1;
          break;
        }
      }
    }
  }
  return Math.round((matches / claimTokens.size) * 1000) / 1000;
}

/**
 * Extract numeric tokens (e.g., "42%", "2024", "3.5") to catch fabricated/altered statistics.
 */
function extractNumbers(text: string): string[] {
  const matches = text.match(/\b\d+(?:[.,]\d+)?%?\b/g);
  return matches ? [...new Set(matches.map((m) => m.replace(/,/g, '')))] : [];
}

export function hasMinimumNotesContent(notes: string): { ok: boolean; reason: string | null } {
  const trimmed = notes.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Research notes are empty. Please provide factual notes before generating an article.' };
  }
  const words = countWords(trimmed);
  if (words < 20) {
    return {
      ok: false,
      reason: `Supplied notes contain only ${words} word${words === 1 ? '' : 's'}. At least 20 words of factual research notes are required to generate a grounded ~200-word article.`,
    };
  }
  return { ok: true, reason: null };
}

export function formatEvidenceId(index: number): string {
  return `E${String(index + 1).padStart(3, '0')}`;
}

export function formatClaimId(index: number): string {
  return `C${String(index + 1).padStart(3, '0')}`;
}

/**
 * Validates and normalizes the Researcher agent's output against the original notes.
 * Enforces unique evidence IDs and deterministically checks whether source_text actually
 * appears in or closely matches the user-supplied notes.
 */
export function validateResearcherOutput(
  raw: unknown,
  originalNotes: string
): ValidatedResearcherResult {
  const notesCheck = hasMinimumNotesContent(originalNotes);
  if (!notesCheck.ok) {
    return {
      sufficient: false,
      insufficiencyReason: notesCheck.reason,
      facts: [],
      key_concepts: [],
      contradictions: [],
      missing_information: [],
      warnings: [notesCheck.reason ?? 'Insufficient notes.'],
    };
  }

  const parsed = ResearcherOutputSchema.safeParse(raw);
  if (!parsed.success) {
    const issueMsg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Malformed Researcher agent output: ${issueMsg}`);
  }

  const normalizedNotes = normalizeTextForMatch(originalNotes);
  const usedIds = new Set<string>();
  const facts: ValidatedEvidenceItem[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < parsed.data.facts.length; i++) {
    const rawFact = parsed.data.facts[i];
    // Guarantee unique evidence IDs matching clean E### format
    let eid = rawFact.evidence_id.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!/^E\d{2,}$/.test(eid) || usedIds.has(eid)) {
      let nextIdx = facts.length;
      while (usedIds.has(formatEvidenceId(nextIdx))) nextIdx += 1;
      eid = formatEvidenceId(nextIdx);
      warnings.push(`Normalized duplicate or irregular evidence ID "${rawFact.evidence_id}" to "${eid}".`);
    }
    usedIds.add(eid);

    const normalizedQuote = normalizeTextForMatch(rawFact.source_text);
    const exactMatch =
      normalizedQuote.length >= 6 && normalizedNotes.includes(normalizedQuote);
    const overlapWithNotes = computeTokenOverlap(rawFact.source_text, originalNotes);
    const sourceVerified = exactMatch || overlapWithNotes >= 0.72;

    const ambiguityPattern = /\b(unclear|ambiguous|unknown|not specified|possibly|may or may not|conflicting|contradict|inconclusive|preliminary|estimated|approx(?:imately)?)\b/i;
    const isAmbiguous =
      ambiguityPattern.test(rawFact.claim) ||
      ambiguityPattern.test(rawFact.source_text) ||
      !sourceVerified;

    let verificationNote: string | null = null;
    if (exactMatch) {
      verificationNote = 'Exact source excerpt matched in supplied notes.';
    } else if (overlapWithNotes >= 0.72) {
      verificationNote = `Source excerpt matched notes lexically (${Math.round(overlapWithNotes * 100)}% token overlap).`;
    } else {
      verificationNote = `Source quote could not be strongly verified against notes (${Math.round(overlapWithNotes * 100)}% token overlap).`;
      warnings.push(`Evidence ${eid} source quote had weak match against supplied notes.`);
    }

    facts.push({
      evidence_id: eid,
      claim: rawFact.claim,
      source_text: rawFact.source_text,
      source_location: rawFact.source_location || `Excerpt ${i + 1}`,
      confidence: Math.max(0, Math.min(1, Number(rawFact.confidence.toFixed(3)))),
      source_verified: sourceVerified,
      verification_note: verificationNote,
      is_ambiguous: isAmbiguous,
    });
  }

  const verifiedCount = facts.filter((f) => f.source_verified).length;
  if (facts.length === 0) {
    return {
      sufficient: false,
      insufficiencyReason:
        'No verifiable factual statements could be extracted from the supplied notes.',
      facts: [],
      key_concepts: parsed.data.key_concepts,
      contradictions: parsed.data.contradictions,
      missing_information: parsed.data.missing_information,
      warnings: [...warnings, 'Researcher extracted zero factual statements.'],
    };
  }

  if (verifiedCount < 2 && facts.length < 2) {
    return {
      sufficient: false,
      insufficiencyReason:
        'Only one factual statement was extracted. A reliable ~200-word evidence-backed article requires more supporting facts.',
      facts,
      key_concepts: parsed.data.key_concepts,
      contradictions: parsed.data.contradictions,
      missing_information: parsed.data.missing_information,
      warnings,
    };
  }

  if (verifiedCount === 0) {
    return {
      sufficient: false,
      insufficiencyReason:
        'Extracted evidence quotes could not be verified against the original research notes. Generation halted to prevent hallucination.',
      facts,
      key_concepts: parsed.data.key_concepts,
      contradictions: parsed.data.contradictions,
      missing_information: parsed.data.missing_information,
      warnings,
    };
  }

  return {
    sufficient: true,
    insufficiencyReason: null,
    facts,
    key_concepts: [...new Set(parsed.data.key_concepts)],
    contradictions: [...new Set(parsed.data.contradictions)],
    missing_information: [...new Set(parsed.data.missing_information)],
    warnings,
  };
}

export function isWordCountInRange(wordCount: number, target = 200): { ok: boolean; min: number; max: number } {
  const min = Math.max(120, Math.round(target * 0.72)); // 144 for target 200
  const max = Math.round(target * 1.32); // 264 for target 200
  return { ok: wordCount >= min && wordCount <= max, min, max };
}

/**
 * Deterministic Evidence Validation Engine for a Writer draft.
 * - Rejects nonexistent evidence IDs.
 * - Detects claims without any evidence reference.
 * - Detects numeric/statistical mismatches not present in cited evidence.
 * - Checks lexical overlap between each claim and its cited evidence items.
 * - Separates verified, uncertain, and unsupported claims.
 * - Never treats model confidence scores as proof of factual accuracy.
 */
export function validateWriterDraft(
  raw: unknown,
  validatedEvidence: ValidatedResearcherResult,
  targetWordCount = 200
): ValidatedWriterDraft {
  const parsed = WriterOutputSchema.safeParse(raw);
  if (!parsed.success) {
    const issueMsg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Malformed Writer agent output: ${issueMsg}`);
  }

  const evidenceMap = new Map<string, ValidatedEvidenceItem>();
  for (const item of validatedEvidence.facts) {
    evidenceMap.set(item.evidence_id.toUpperCase(), item);
  }

  const seenClaimIds = new Set<string>();
  const claims: ValidatedArticleClaim[] = [];
  const validationIssues: string[] = [];
  let invalidRefCount = 0;
  let unlinkedClaimCount = 0;

  for (let i = 0; i < parsed.data.article_claims.length; i++) {
    const rc = parsed.data.article_claims[i];
    let cid = rc.claim_id.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!/^C\d{2,}$/.test(cid) || seenClaimIds.has(cid)) {
      let nextIdx = claims.length;
      while (seenClaimIds.has(formatClaimId(nextIdx))) nextIdx += 1;
      cid = formatClaimId(nextIdx);
    }
    seenClaimIds.add(cid);

    const uniqueRefs = [...new Set(rc.evidence_ids.map((id) => id.trim().toUpperCase()).filter(Boolean))];
    const validRefs: string[] = [];
    const invalidRefs: string[] = [];

    for (const ref of uniqueRefs) {
      if (evidenceMap.has(ref)) {
        validRefs.push(ref);
      } else {
        invalidRefs.push(ref);
      }
    }

    if (invalidRefs.length > 0) {
      invalidRefCount += invalidRefs.length;
      validationIssues.push(
        `Claim ${cid} cites nonexistent evidence ID(s): ${invalidRefs.join(', ')}.`
      );
    }

    if (validRefs.length === 0) {
      unlinkedClaimCount += 1;
      const reason =
        invalidRefs.length > 0
          ? `Rejected: references only invalid evidence ID(s) (${invalidRefs.join(', ')}).`
          : 'Rejected: factual claim has no supporting evidence reference.';
      validationIssues.push(`Claim ${cid} has no valid evidence reference.`);
      claims.push({
        claim_id: cid,
        text: rc.text,
        evidence_ids: [],
        invalid_evidence_ids: invalidRefs,
        verification_status: 'unsupported',
        verification_note: reason,
        overlap_score: 0,
      });
      continue;
    }

    const citedEvidenceText = validRefs
      .map((id) => evidenceMap.get(id)!)
      .map((ev) => `${ev.claim} ${ev.source_text}`)
      .join(' ');
    const citedHasUnverifiedSource = validRefs.some((id) => !evidenceMap.get(id)!.source_verified);

    const overlapScore = computeTokenOverlap(rc.text, citedEvidenceText);
    const claimNums = extractNumbers(rc.text);
    const evNums = new Set(extractNumbers(citedEvidenceText));
    const missingNums = claimNums.filter((n) => !evNums.has(n));

    let status: 'verified' | 'uncertain' | 'unsupported' = 'verified';
    let note = `Linked to ${validRefs.join(', ')} (${Math.round(overlapScore * 100)}% lexical overlap).`;

    if (invalidRefs.length > 0) {
      status = 'unsupported';
      note = `Contains invalid evidence reference(s): ${invalidRefs.join(', ')}.`;
    } else if (missingNums.length > 0) {
      status = 'unsupported';
      note = `Numeric value(s) [${missingNums.join(', ')}] not found in cited evidence ${validRefs.join(', ')}.`;
      validationIssues.push(`Claim ${cid}: ${note}`);
    } else if (overlapScore < 0.22) {
      status = 'unsupported';
      note = `Weak grounding (${Math.round(overlapScore * 100)}% lexical overlap) with cited evidence ${validRefs.join(', ')}.`;
      validationIssues.push(`Claim ${cid}: ${note}`);
    } else if (citedHasUnverifiedSource || overlapScore < 0.38) {
      status = 'uncertain';
      note = citedHasUnverifiedSource
        ? `Cited evidence contains a quote that could not be strongly verified verbatim.`
        : `Moderate lexical overlap (${Math.round(overlapScore * 100)}%) — verify semantic alignment.`;
    }

    claims.push({
      claim_id: cid,
      text: rc.text,
      evidence_ids: validRefs,
      invalid_evidence_ids: invalidRefs,
      verification_status: status,
      verification_note: note,
      overlap_score: overlapScore,
    });
  }

  // Strip inline [E001] markers before counting natural prose words
  const proseOnly = parsed.data.article_text.replace(/\[E\d{2,}(?:\s*,\s*E\d{2,})*\]/gi, ' ');
  const wordCount = countWords(proseOnly);
  const wcRange = isWordCountInRange(wordCount, targetWordCount);

  if (claims.length === 0) {
    validationIssues.push('Writer produced zero claim-to-evidence mappings.');
  }
  if (!wcRange.ok) {
    validationIssues.push(
      `Article length (${wordCount} words) is outside the expected ${wcRange.min}–${wcRange.max} word range for ~${targetWordCount} words.`
    );
  }

  const verifiedClaims = claims.filter((c) => c.verification_status === 'verified').length;
  const uncertainClaims = claims.filter((c) => c.verification_status === 'uncertain').length;
  const unsupportedClaims = claims.filter((c) => c.verification_status === 'unsupported').length;

  const passedDeterministicChecks =
    claims.length > 0 &&
    invalidRefCount === 0 &&
    unlinkedClaimCount === 0 &&
    unsupportedClaims === 0;

  return {
    article_text: parsed.data.article_text,
    word_count: wordCount,
    word_count_in_range: wcRange.ok,
    claims,
    summary: {
      totalClaims: claims.length,
      verifiedClaims,
      uncertainClaims,
      unsupportedClaims,
      invalidRefCount,
      unlinkedClaimCount,
      wordCount,
      wordCountInRange: wcRange.ok,
      passedDeterministicChecks,
      issues: validationIssues,
    },
  };
}

/**
 * Validates the Critic agent's structured output and enforces the safety invariant:
 * The Critic can NEVER approve a draft that fails deterministic evidence validation
 * (e.g., invalid evidence IDs, unlinked claims, or unsupported numeric/factual claims).
 */
export function validateCriticOutput(
  raw: unknown,
  draft: ValidatedWriterDraft,
  targetWordCount = 200
): ValidatedCriticDecision {
  const parsed = CriticOutputSchema.safeParse(raw);
  if (!parsed.success) {
    const issueMsg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Malformed Critic agent output: ${issueMsg}`);
  }

  const wcRange = isWordCountInRange(draft.word_count, targetWordCount);
  const mergedIssues: ArticleCriticIssue[] = [...parsed.data.issues];
  const overrideReasons: string[] = [];

  // Inject deterministic validator failures so they cannot be silently skipped
  for (const claim of draft.claims) {
    if (claim.invalid_evidence_ids.length > 0) {
      const exists = mergedIssues.some(
        (iss) => iss.claim_id === claim.claim_id && iss.issue_type === 'invalid_evidence_ref'
      );
      if (!exists) {
        mergedIssues.push({
          claim_id: claim.claim_id,
          issue_type: 'invalid_evidence_ref',
          description: `References nonexistent evidence ID(s): ${claim.invalid_evidence_ids.join(', ')}.`,
          evidence_ids: claim.invalid_evidence_ids,
          suggested_correction: 'Replace with valid evidence IDs from the Researcher output or remove the claim.',
        });
      }
    } else if (claim.evidence_ids.length === 0 || claim.verification_status === 'unsupported') {
      const exists = mergedIssues.some(
        (iss) => iss.claim_id === claim.claim_id && iss.issue_type === 'unsupported_claim'
      );
      if (!exists) {
        mergedIssues.push({
          claim_id: claim.claim_id,
          issue_type: 'unsupported_claim',
          description: claim.verification_note ?? 'Claim is not adequately supported by valid evidence.',
          evidence_ids: claim.evidence_ids,
          suggested_correction: 'Rewrite strictly from supplied evidence or remove this claim.',
        });
      }
    }
  }

  if (!wcRange.ok) {
    const exists = mergedIssues.some((iss) => iss.issue_type === 'word_count');
    if (!exists) {
      mergedIssues.push({
        claim_id: 'ARTICLE',
        issue_type: 'word_count',
        description: `Article is ${draft.word_count} words; target is approximately ${targetWordCount} words (${wcRange.min}–${wcRange.max}).`,
        evidence_ids: [],
        suggested_correction: `Adjust the article length to be close to ${targetWordCount} words without adding unsupported facts.`,
      });
    }
  }

  if (!draft.summary.passedDeterministicChecks) {
    overrideReasons.push('Deterministic evidence validator detected unsupported or invalidly cited claims.');
  }
  if (!wcRange.ok) {
    overrideReasons.push(`Word count (${draft.word_count}) is outside the ${wcRange.min}–${wcRange.max} target range.`);
  }
  if (parsed.data.issues.some((iss) => iss.issue_type === 'fabricated_fact' || iss.issue_type === 'contradiction')) {
    overrideReasons.push('Critic flagged a fabricated fact or contradiction.');
  }

  const effectiveApproved =
    parsed.data.approved &&
    draft.summary.passedDeterministicChecks &&
    wcRange.ok &&
    overrideReasons.length === 0;

  let overallScore = Math.max(0, Math.min(100, Math.round(parsed.data.overall_score)));
  if (!effectiveApproved && overallScore >= 85) {
    // Prevent misleadingly high score when approval was blocked
    overallScore = Math.min(overallScore, 74);
  }

  const feedbackParts: string[] = [];
  if (parsed.data.feedback_for_writer.trim()) {
    feedbackParts.push(parsed.data.feedback_for_writer.trim());
  }
  if (overrideReasons.length > 0 && !effectiveApproved) {
    feedbackParts.push(`Validation gate blocked approval: ${overrideReasons.join(' ')}`);
  }

  return {
    raw_approved: parsed.data.approved,
    effective_approved: effectiveApproved,
    overall_score: overallScore,
    word_count: draft.word_count,
    word_count_ok: wcRange.ok,
    issues: mergedIssues,
    feedback_for_writer: feedbackParts.join(' '),
    missing_information: parsed.data.missing_information,
    contradictions: parsed.data.contradictions,
    override_reason: parsed.data.approved && !effectiveApproved ? overrideReasons.join(' ') : null,
  };
}

/**
 * Strips any accidental sensitive fields from metadata persisted to execution logs.
 */
export function sanitizeLogMetadata(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;
    if (typeof value === 'string') {
      out[key] = value
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
        .replace(/AIza[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
        .slice(0, 1200);
    } else if (Array.isArray(value)) {
      out[key] = value.slice(0, 50).map((item) =>
        typeof item === 'object' && item !== null && !Array.isArray(item)
          ? sanitizeLogMetadata(item as Record<string, unknown>)
          : typeof item === 'string'
            ? item.slice(0, 300)
            : item
      );
    } else if (typeof value === 'object' && value !== null) {
      out[key] = sanitizeLogMetadata(value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}
