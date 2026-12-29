import { callJsonInteraction } from '../gemini.ts';
import {
  CRITIC_JSON_SCHEMA,
  RESEARCHER_JSON_SCHEMA,
  WRITER_JSON_SCHEMA,
  type AgentCallOptions,
  type ArticleAgentProvider,
  type ValidatedArticleClaim,
  type ValidatedResearcherResult,
  type ValidatedWriterDraft,
} from './types.ts';
import type { ArticleCriticIssue } from '../../db/schema.ts';

/**
 * Builds the Researcher prompt strictly isolating user-provided notes.
 */
export function buildResearcherPrompt(notes: string, topic: string): string {
  return [
    topic ? `REQUESTED ARTICLE TOPIC: ${topic}` : 'REQUESTED ARTICLE TOPIC: Derive strictly from the supplied notes.',
    '',
    'USER-PROVIDED RESEARCH NOTES:',
    '"""',
    notes.trim(),
    '"""',
    '',
    'TASK:',
    'Extract every distinct factual statement, key concept, finding, definition, and relationship explicitly stated in the notes above.',
    '- Assign unique sequential evidence IDs: E001, E002, E003, ...',
    '- Copy the exact verbatim supporting substring into source_text.',
    '- Identify the paragraph or bullet location in source_location.',
    '- Flag any contradictions or missing information in the corresponding arrays.',
    '- NEVER introduce outside knowledge or invent missing numbers/facts.',
  ].join('\n');
}

/**
 * Builds the Writer prompt STRICTLY from validated Researcher evidence only.
 * The raw notes and general model knowledge are intentionally excluded so the Writer
 * cannot leak unvalidated claims.
 */
export function buildWriterPrompt(params: {
  validatedEvidence: ValidatedResearcherResult;
  topic: string;
  targetWordCount: number;
  criticFeedback?: string;
  previousDraft?: {
    article_text: string;
    claims: ValidatedArticleClaim[];
  };
  issuesToFix?: ArticleCriticIssue[];
}): string {
  const evidenceBlock = params.validatedEvidence.facts
    .map(
      (f) =>
        `${f.evidence_id}: "${f.claim}"\n  Source quote (${f.source_location}${f.source_verified ? ', verified in notes' : ', unverified quote'}): "${f.source_text}"`
    )
    .join('\n\n');

  const parts: string[] = [
    params.topic ? `TOPIC: ${params.topic}` : 'TOPIC: Summarize the validated evidence below.',
    `TARGET LENGTH: Approximately ${params.targetWordCount} words (strictly between ${Math.max(120, Math.round(params.targetWordCount * 0.72))} and ${Math.round(params.targetWordCount * 1.32)} words, excluding inline [E###] markers).`,
    '',
    'VALIDATED EVIDENCE (ONLY ALLOWED SOURCE OF FACTS):',
    evidenceBlock,
  ];

  if (params.validatedEvidence.key_concepts.length > 0) {
    parts.push('', `KEY CONCEPTS: ${params.validatedEvidence.key_concepts.join(', ')}`);
  }
  if (params.validatedEvidence.contradictions.length > 0) {
    parts.push('', `KNOWN CONTRADICTIONS IN NOTES:\n- ${params.validatedEvidence.contradictions.join('\n- ')}`);
  }
  if (params.validatedEvidence.missing_information.length > 0) {
    parts.push('', `GAPS / MISSING INFORMATION (DO NOT GUESS OR FILL):\n- ${params.validatedEvidence.missing_information.join('\n- ')}`);
  }

  if (params.previousDraft && params.criticFeedback) {
    parts.push(
      '',
      '=== REVISION REQUIRED ===',
      'PREVIOUS DRAFT:',
      params.previousDraft.article_text,
      '',
      'CRITIC FEEDBACK TO INCORPORATE:',
      params.criticFeedback
    );
    if (params.issuesToFix && params.issuesToFix.length > 0) {
      parts.push(
        '',
        'SPECIFIC ISSUES TO RESOLVE:',
        ...params.issuesToFix.map(
          (iss) => `- [${iss.claim_id}] (${iss.issue_type}): ${iss.description} -> Fix: ${iss.suggested_correction}`
        )
      );
    }
  }

  parts.push(
    '',
    'OUTPUT RULES:',
    '- Write in simple, clear, professional academic English with logical paragraphs.',
    '- Preserve technical terminology from the evidence.',
    '- Include unobtrusive inline citations like [E001] or [E001, E003] after factual sentences inside article_text.',
    '- Do NOT add any outside fact, date, statistic, author, or unsupported conclusion.',
    '- Populate article_claims with EVERY factual claim made in article_text, each with sequential claim_id (C001, C002, ...) and at least one valid evidence_id from the list above.',
    '- Use exact key terms and numbers from the cited evidence so claims remain strictly faithful and auditable.'
  );

  return parts.join('\n');
}

/**
 * Builds the Critic prompt giving the Critic independent access to the original notes,
 * validated evidence, the Writer's draft, AND the deterministic validation summary.
 */
export function buildCriticPrompt(params: {
  originalNotes: string;
  validatedEvidence: ValidatedResearcherResult;
  draft: ValidatedWriterDraft;
  topic: string;
  targetWordCount: number;
  reviewRound: number;
}): string {
  const evidenceBlock = params.validatedEvidence.facts
    .map((f) => `${f.evidence_id}: "${f.claim}" | Quote: "${f.source_text}" | VerifiedInNotes: ${f.source_verified}`)
    .join('\n');

  const claimsBlock = params.draft.claims
    .map(
      (c) =>
        `${c.claim_id}: "${c.text}" | Cited: [${c.evidence_ids.join(', ') || 'NONE'}] | InvalidRefs: [${c.invalid_evidence_ids.join(', ') || 'NONE'}] | ValidatorStatus: ${c.verification_status}${c.verification_note ? ` (${c.verification_note})` : ''}`
    )
    .join('\n');

  return [
    `REVIEW ROUND: ${params.reviewRound} of 3`,
    params.topic ? `REQUESTED TOPIC: ${params.topic}` : 'REQUESTED TOPIC: Based on supplied notes.',
    `TARGET LENGTH: ~${params.targetWordCount} words (actual prose word count: ${params.draft.word_count}).`,
    '',
    'ORIGINAL RESEARCH NOTES:',
    '"""',
    params.originalNotes.trim(),
    '"""',
    '',
    'EXTRACTED EVIDENCE:',
    evidenceBlock,
    '',
    'DRAFT ARTICLE TO EVALUATE:',
    '"""',
    params.draft.article_text,
    '"""',
    '',
    'CLAIM-TO-EVIDENCE MAPPINGS & DETERMINISTIC VALIDATION:',
    claimsBlock,
    '',
    'EVALUATION CHECKLIST (ALL 9 CRITERIA):',
    '1. Factual accuracy against the original research notes.',
    '2. Evidence support for every single factual claim.',
    '3. Unsupported or fabricated statements (even plausible sounding ones).',
    '4. Incorrect interpretation or overgeneralization of evidence.',
    '5. Missing important information from the supplied notes.',
    '6. Contradictions with the supplied notes.',
    '7. Adherence to the requested topic.',
    `8. Approximate length of ${params.targetWordCount} words (acceptable roughly 144–264 words).`,
    '9. Whether each cited evidence_id genuinely supports the associated claim.',
    '',
    'DECISION RULES:',
    '- Set approved=false if ANY claim is unsupported, fabricated, cites invalid/mismatched evidence, contradicts the notes, or drifts outside the acceptable word count.',
    '- Do NOT approve an article merely because it reads smoothly.',
    '- Provide concrete, actionable feedback_for_writer referencing specific claim_id values.',
  ].join('\n');
}

export const geminiArticleAgentProvider: ArticleAgentProvider = {
  modelName: 'gemini-helium',

  async runResearcher(notes: string, topic: string, opts?: AgentCallOptions): Promise<unknown> {
    return callJsonInteraction({
      prompt: buildResearcherPrompt(notes, topic),
      systemInstruction:
        'You are the Researcher Agent in an evidence-grounded scientific writing pipeline. Extract ONLY facts explicitly stated in the user notes with exact verbatim source quotes and unique evidence IDs (E001, E002...). Never invent facts or consult outside knowledge. Return valid JSON matching the requested schema.',
      schema: RESEARCHER_JSON_SCHEMA,
      task: 'research_analysis',
      thinkingLevel: 'low',
      signal: opts?.signal,
    });
  },

  async runWriter(params): Promise<unknown> {
    return callJsonInteraction({
      prompt: buildWriterPrompt(params),
      systemInstruction:
        'You are the Writer Agent in an evidence-grounded scientific writing pipeline. You receive ONLY validated evidence from the Researcher Agent. Write a natural, crisp, professional ~200-word article using ONLY those facts. Every factual claim must map to valid evidence IDs. Never add external facts or unsupported conclusions. Return valid JSON matching the requested schema.',
      schema: WRITER_JSON_SCHEMA,
      task: 'normal_explanation',
      thinkingLevel: 'low',
      signal: params.opts?.signal,
    });
  },

  async runCritic(params): Promise<unknown> {
    return callJsonInteraction({
      prompt: buildCriticPrompt(params),
      systemInstruction:
        'You are the independent Critic Agent in an evidence-grounded scientific writing pipeline. Strictly verify every sentence and claim against the original research notes and extracted evidence. Reject unsupported, exaggerated, fabricated, or mis-cited statements even when they sound convincing. Return valid JSON matching the requested schema.',
      schema: CRITIC_JSON_SCHEMA,
      task: 'complex_reasoning',
      thinkingLevel: 'medium',
      signal: params.opts?.signal,
    });
  },
};
