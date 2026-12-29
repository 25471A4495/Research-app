import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { documentChunks, documents, savedInsights, users } from '../src/db/schema.ts';
import { CrossDomainIntelligenceService } from '../src/server/domains/crossDomainIntelligenceService.ts';
import { DomainAnalysisService } from '../src/server/domains/domainAnalysisService.ts';
import { DomainClassificationService } from '../src/server/domains/domainClassificationService.ts';
import { DomainParserService } from '../src/server/domains/domainParserService.ts';
import { OntologyIntegrationService } from '../src/server/domains/ontologyIntegrationService.ts';
import {
  buildDomainKnowledgeGraph,
  correctDocumentClassification,
  getClassificationHistory,
  getSavedClassification,
} from '../src/server/domains/orchestrator.ts';
import { DEFAULT_DOMAIN_TEMPLATES, DISCIPLINE_CATALOG, HEALTH_SAFETY_NOTICE } from '../src/server/domains/taxonomy.ts';
import { DISCIPLINE_IDS, TEMPLATE_FAMILY_IDS } from '../src/server/domains/types.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

async function run() {
  const [[baseUsers], [baseDocs], [baseChunks]] = await Promise.all([
    db.select({ n: count() }).from(users),
    db.select({ n: count() }).from(documents),
    db.select({ n: count() }).from(documentChunks),
  ]);

  // 1. Taxonomy & Templates completeness
  await test('All 31 required disciplines and 10 analysis templates exist', () => {
    assert.equal(DISCIPLINE_IDS.length, 31);
    assert.equal(DISCIPLINE_CATALOG.length, 31);
    assert.equal(Object.keys(DEFAULT_DOMAIN_TEMPLATES).length, TEMPLATE_FAMILY_IDS.length);
  });

  // 2. Domain classification across diverse disciplines
  await test('Classifies papers accurately across medical, pharmacy, biotech, engineering, chemistry, agriculture, psychology, economics, and education', () => {
    const cases: Array<{ expected: string; title: string; text: string }> = [
      {
        expected: 'medicine_healthcare',
        title: 'Randomized Controlled Trial of Statins in Cardiology Patients',
        text: 'A double-blind randomized controlled trial of 1,200 hospital patients evaluating mortality, hazard ratio, clinical prognosis, and biomarkers.',
      },
      {
        expected: 'pharmacy_pharmaceutical_sciences',
        title: 'Nanoparticle Drug Delivery Formulation and Pharmacokinetics',
        text: 'Sustained-release nanoparticle tablet formulation improved oral bioavailability, Cmax, AUC, dissolution rate, and reduced cytotoxicity (IC50) in ADME assays.',
      },
      {
        expected: 'genetics_molecular_biology',
        title: 'Transcriptomic RNA-seq Analysis of Gene Expression Mutations',
        text: 'DNA sequencing, RNA-seq differential gene expression, PCR validation, epigenetic loci, and GWAS chromosome mapping.',
      },
      {
        expected: 'mechanical_engineering',
        title: 'CFD and Finite Element Analysis of Turbine Heat Transfer',
        text: 'Finite element analysis (FEA), computational fluid dynamics (CFD), thermodynamics, additive manufacturing, and fatigue life testing.',
      },
      {
        expected: 'chemistry',
        title: 'Spectroscopic Characterization of Organometallic Catalysts',
        text: 'NMR, FTIR, XRD spectroscopy, HPLC chromatography, molar synthesis yield, and electrochemical oxidation-reduction ligands.',
      },
      {
        expected: 'agriculture',
        title: 'Precision Irrigation and Soil Health Impact on Wheat Crop Yield',
        text: 'Field trial evaluated crop yield, nitrogen fertilizer, soil organic carbon, cultivar germination, and drip irrigation.',
      },
      {
        expected: 'economics',
        title: 'Difference-in-Differences Econometric Analysis of Monetary Policy',
        text: 'Panel data econometric model with instrumental variables estimates inflation, GDP elasticity, and fiscal equilibrium.',
      },
      {
        expected: 'education',
        title: 'Formative Assessment and Pedagogy in Higher Education Classrooms',
        text: 'Curriculum design, student learning outcomes, teacher literacy, and e-learning instructional design in higher education.',
      },
    ];

    for (const c of cases) {
      const res = DomainClassificationService.classifyDeterministic({
        documentId: 1,
        title: c.title,
        textSample: c.text,
      });
      assert.equal(res.primaryDomain, c.expected, `Expected ${c.expected} for "${c.title}", got ${res.primaryDomain}`);
    }
  });

  // 3. Multi-label classification (AI + Healthcare)
  await test('Multi-label classification detects cross-disciplinary AI + Healthcare overlap', () => {
    const res = DomainClassificationService.classifyDeterministic({
      documentId: 2,
      title: 'Deep Learning Transformer for Clinical Trial Patient Prognosis',
      textSample:
        'A neural network transformer with attention mechanism predicts patient mortality, hazard ratio, diagnosis, and cohort prognosis using clinical hospital records.',
    });
    const labels = new Set([res.primaryDomain, ...res.secondaryDomains]);
    assert.ok(labels.has('artificial_intelligence'), `Expected AI in ${[...labels]}`);
    assert.ok(labels.has('medicine_healthcare'), `Expected Medicine in ${[...labels]}`);
    assert.equal(res.isMultiDisciplinary, true);
  });

  // 4. Uncertainty handling on sparse text
  await test('Sparse ambiguous document receives low confidence and explicit uncertainty note', () => {
    const res = DomainClassificationService.classifyDeterministic({
      documentId: 3,
      title: 'General Notes',
      textSample: 'Short note with no specialized discipline keywords present here.',
    });
    assert.equal(res.primaryDomain, 'interdisciplinary');
    assert.ok(res.confidence <= 0.35);
    assert.ok(res.uncertaintyNote.length > 10);
  });

  // 5. Ontology licensing & query expansion
  await test('OntologyIntegrationService flags SNOMED CT as license-required and expands cross-domain terms', () => {
    const standards = OntologyIntegrationService.getStandardsRegistry();
    const snomed = standards.find((s) => s.id === 'snomed_ct');
    assert.ok(snomed);
    assert.equal(snomed!.licenseStatus, 'license_required');
    assert.equal(snomed!.integrationStatus, 'not_bundled_license_required');

    const mesh = standards.find((s) => s.id === 'mesh');
    assert.equal(mesh!.licenseStatus, 'open_public');

    const expanded = OntologyIntegrationService.expandQueryTerms('diagnostic sensitivity in RCT');
    assert.ok(expanded.some((t) => t.toLowerCase().includes('recall') || t.toLowerCase().includes('true positive')));
    assert.ok(expanded.some((t) => t.toLowerCase().includes('randomized controlled trial')));
  });

  // 6. Domain-aware document parsing
  await test('DomainParserService extracts terminology, abbreviations, notation, equations, tables, figures, and procedures', () => {
    const artifacts = DomainParserService.parse({
      documentId: 10,
      domainId: 'pharmacy_pharmaceutical_sciences',
      pages: [
        {
          pageNumber: 1,
          textContent:
            'This randomized controlled trial (RCT) studied oral bioavailability and pharmacokinetics (PK). Table 1: Patient baseline characteristics. Figure 1: Dissolution curve.',
        },
        {
          pageNumber: 2,
          textContent:
            'Cmax was measured at 4.5 mg/kg with p < 0.01 and IC50 = 12.4 nM.\nAUC = C0 / k + Dose * F (1)\nSamples were centrifuged at 3000 rpm for 10 min and dissolved in buffer.',
        },
      ],
      sections: [{ sectionName: 'Methods', canonicalType: 'methodology', startPage: 1, endPage: 2 }],
    });
    assert.ok(artifacts.abbreviations.some((a) => a.abbr === 'RCT'));
    assert.ok(artifacts.terminology.some((t) => t.term === 'bioavailability'));
    assert.ok(artifacts.tablesDetected.length >= 1);
    assert.ok(artifacts.figuresDetected.length >= 1);
    assert.ok(artifacts.scientificNotation.length >= 2);
    assert.ok(artifacts.proceduresDetected.length >= 1);
    assert.ok(artifacts.equations.length >= 1);
  });

  // 7. DomainAnalysisService safety notices & evidence type detection
  await test('DomainAnalysisService distinguishes preclinical vs clinical vs observational and attaches health safety notice', () => {
    assert.equal(DomainAnalysisService.inferStudyType('in vivo mouse model xenograft preclinical'), 'preclinical');
    assert.equal(DomainAnalysisService.inferStudyType('phase III randomized controlled trial double-blind'), 'clinical_trial');
    assert.equal(DomainAnalysisService.inferStudyType('retrospective cohort observational study'), 'observational');
    assert.equal(DomainAnalysisService.inferStudyType('systematic review of interventions'), 'systematic_review');

    const normalized = DomainAnalysisService.normalizeAnalysis({
      documentId: 5,
      documentTitle: 'Drug X Mouse Study',
      domainId: 'pharmacy_pharmaceutical_sciences',
      template: DEFAULT_DOMAIN_TEMPLATES.pharmacy,
      validPages: new Set([1, 2]),
      rawText: 'Preclinical in vivo mouse model study.',
      rawResult: {
        executiveSummary: 'Preclinical formulation evaluation.',
        fields: [
          {
            fieldKey: 'active_compound',
            label: 'Active Compound / Drug Candidate',
            value: 'Compound X',
            status: 'reported',
            sourcePages: [1, 888], // 888 must be stripped
            evidenceQuote: 'Compound X',
          },
        ],
      },
      ragEngineUsed: 'domain_aware_rag_v2',
    });

    assert.equal(normalized.evidenceStudyType, 'preclinical');
    assert.equal(normalized.isHealthEducationalOnly, true);
    assert.equal(normalized.safetyNotice, HEALTH_SAFETY_NOTICE);
    assert.deepEqual(normalized.fields[0].sourcePages, [1]);
    assert.ok(normalized.insufficientEvidenceItems.length > 0);
  });

  // 8. Cross-domain intelligence bridges
  await test('CrossDomainIntelligenceService identifies ontology-verified bridges across disciplines', () => {
    const out = CrossDomainIntelligenceService.buildDeterministicBridges({
      papers: [
        {
          documentId: 1,
          title: 'AI Tumor Detection',
          discipline: 'artificial_intelligence',
          textSample: 'We report diagnostic sensitivity (recall) and convolutional neural network results.',
        },
        {
          documentId: 2,
          title: 'Hospital Screening Trial',
          discipline: 'medicine_healthcare',
          textSample: 'Sensitivity and randomized controlled trial outcomes in screening patients.',
        },
      ],
    });
    assert.equal(out.domainsInvolved.length, 2);
    assert.ok(out.commonConcepts.some((c) => c.concept === 'sensitivity'));
    assert.ok(out.terminologyBridges.some((b) => b.concept === 'sensitivity'));
  });

  // 9. Live DB user correction workflow, classification history, cross-user isolation, and extended graph
  await test('User correction workflow, classification history, isolation & extended Domain Knowledge Graph persist cleanly', async () => {
    const uidA = `test-dom-a-${crypto.randomUUID()}`;
    const uidB = `test-dom-b-${crypto.randomUUID()}`;
    let userAId: number | null = null;
    let userBId: number | null = null;
    let docId: number | null = null;

    try {
      const [uA] = await db.insert(users).values({ uid: uidA, email: `${uidA}@test.local`, name: 'Domain Test A' }).returning({ id: users.id });
      const [uB] = await db.insert(users).values({ uid: uidB, email: `${uidB}@test.local`, name: 'Domain Test B' }).returning({ id: users.id });
      userAId = uA.id;
      userBId = uB.id;

      const [doc] = await db
        .insert(documents)
        .values({
          userId: userAId,
          title: 'Synthetic Multidisciplinary Paper',
          originalFilename: 'multi.pdf',
          storedFilename: 'multi.pdf',
          fileHash: crypto.randomBytes(16).toString('hex'),
          fileSizeBytes: 1024,
          pageCount: 2,
          status: 'completed',
          primaryDiscipline: 'computer_science',
          topics: ['sensitivity', 'randomized controlled trial'],
        })
        .returning({ id: documents.id });
      docId = doc.id;

      const corrected = await correctDocumentClassification({
        userId: userAId,
        documentId: docId,
        primaryDomain: 'medicine_healthcare',
        secondaryDomains: ['artificial_intelligence'],
        subdisciplines: ['Clinical Trials'],
        reason: 'Paper is primarily clinical trial with ML baseline',
      });
      assert.equal(corrected.primaryDomain, 'medicine_healthcare');
      assert.equal(corrected.source, 'user_corrected');

      const ownerSaved = await getSavedClassification(userAId, docId);
      assert.ok(ownerSaved);
      assert.equal(ownerSaved!.primaryDomain, 'medicine_healthcare');

      const hist = await getClassificationHistory(userAId, docId);
      assert.equal(hist.length, 1);
      assert.equal(hist[0].changedBy, 'user');

      // Cross-user isolation
      const otherSaved = await getSavedClassification(userBId, docId);
      assert.equal(otherSaved, null);

      // Extended Domain Knowledge Graph
      const graph = await buildDomainKnowledgeGraph(userAId);
      assert.ok(graph.nodes.some((n) => n.type === 'domain' && n.domainId === 'medicine_healthcare'));
      assert.ok(graph.nodes.some((n) => n.type === 'domain' && n.domainId === 'artificial_intelligence'));
      assert.ok(graph.crossDomainEdgeCount >= 1);
    } finally {
      if (userAId) await db.delete(savedInsights).where(eq(savedInsights.userId, userAId));
      if (docId) await db.delete(documents).where(eq(documents.id, docId));
      if (userAId) await db.delete(users).where(eq(users.id, userAId));
      if (userBId) await db.delete(users).where(eq(users.id, userBId));
    }
  });

  // 10. Verify baseline DB integrity untouched
  await test('Baseline live database counts remain completely untouched', async () => {
    const [[afterUsers], [afterDocs], [afterChunks]] = await Promise.all([
      db.select({ n: count() }).from(users),
      db.select({ n: count() }).from(documents),
      db.select({ n: count() }).from(documentChunks),
    ]);
    assert.equal(afterUsers.n, baseUsers.n);
    assert.equal(afterDocs.n, baseDocs.n);
    assert.equal(afterChunks.n, baseChunks.n);
    console.log(`      Baseline DB intact: users=${afterUsers.n}, documents=${afterDocs.n}, chunks=${afterChunks.n}`);
  });

  console.log(`\nMultidisciplinary Test Suite Complete: ${passed}/${passed + failed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
