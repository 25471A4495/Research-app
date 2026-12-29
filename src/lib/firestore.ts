import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from './firebase.ts';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

export async function testFirestoreConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export type SavedItemKind = 'web_search' | 'audio_transcript' | 'doc_analysis' | 'semantic_match';

export interface SavedResearchItemRecord {
  id: string;
  ownerId: string;
  kind: SavedItemKind;
  title: string;
  summary?: string;
  content: string;
  sourceUrls?: string[];
  tags?: string[];
  createdAt?: { seconds: number } | null;
  updatedAt?: { seconds: number } | null;
}

export type LabPreset = 'lattice' | 'orbital' | 'crystal';

export interface SceneSnapshotRecord {
  id: string;
  ownerId: string;
  name: string;
  preset: LabPreset;
  accentColor: string;
  explodeFactor: number;
  cameraX: number;
  cameraY: number;
  cameraZ: number;
  createdAt?: { seconds: number } | null;
  updatedAt?: { seconds: number } | null;
}

function makeDocId(prefix: string): string {
  const rand = crypto.randomUUID().replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
  return `${prefix}-${rand}`;
}

export async function saveResearchItemToFirestore(input: {
  kind: SavedItemKind;
  title: string;
  summary?: string;
  content: string;
  sourceUrls?: string[];
  tags?: string[];
}): Promise<string> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in with Google to save items to Firestore.');
  const id = makeDocId(input.kind.replace('_', '-'));
  const path = `savedItems/${id}`;
  try {
    const cleanTitle = input.title.trim().slice(0, 200) || 'Untitled research note';
    const cleanContent = input.content.trim().slice(0, 16000) || cleanTitle;
    const cleanSummary = (input.summary ?? cleanContent).trim().slice(0, 600);
    const cleanUrls = (input.sourceUrls ?? [])
      .map((u) => u.trim())
      .filter((u) => /^https?:\/\//i.test(u))
      .slice(0, 10);
    const cleanTags = (input.tags ?? [])
      .map((t) => t.trim().slice(0, 40))
      .filter(Boolean)
      .slice(0, 10);

    await setDoc(doc(db, 'savedItems', id), {
      ownerId: uid,
      kind: input.kind,
      title: cleanTitle,
      summary: cleanSummary,
      content: cleanContent,
      sourceUrls: cleanUrls,
      tags: cleanTags,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listSavedResearchItems(kind?: SavedItemKind): Promise<SavedResearchItemRecord[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const path = 'savedItems';
  try {
    const constraints = kind
      ? [where('ownerId', '==', uid), where('kind', '==', kind), limit(50)]
      : [where('ownerId', '==', uid), limit(50)];
    const snap = await getDocs(query(collection(db, path), ...constraints));
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<SavedResearchItemRecord, 'id'>),
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteSavedResearchItem(itemId: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Authentication required.');
  const path = `savedItems/${itemId}`;
  try {
    await deleteDoc(doc(db, 'savedItems', itemId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveSceneSnapshotToFirestore(input: {
  name: string;
  preset: LabPreset;
  accentColor: string;
  explodeFactor: number;
  cameraX: number;
  cameraY: number;
  cameraZ: number;
}): Promise<string> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in with Google to save 3D snapshots.');
  const id = makeDocId('scene');
  const path = `sceneSnapshots/${id}`;
  try {
    const safeColor = /^#[0-9a-fA-F]{6}$/.test(input.accentColor) ? input.accentColor : '#FF7518';
    const clamp = (n: number, min: number, max: number) =>
      Math.min(max, Math.max(min, Number.isFinite(n) ? Number(n.toFixed(3)) : 0));

    await setDoc(doc(db, 'sceneSnapshots', id), {
      ownerId: uid,
      name: input.name.trim().slice(0, 100) || 'Lab Snapshot',
      preset: input.preset,
      accentColor: safeColor,
      explodeFactor: clamp(input.explodeFactor, 0, 1),
      cameraX: clamp(input.cameraX, -200, 200),
      cameraY: clamp(input.cameraY, -200, 200),
      cameraZ: clamp(input.cameraZ, -200, 200),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listSceneSnapshots(): Promise<SceneSnapshotRecord[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const path = 'sceneSnapshots';
  try {
    const snap = await getDocs(
      query(collection(db, path), where('ownerId', '==', uid), limit(25))
    );
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<SceneSnapshotRecord, 'id'>),
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteSceneSnapshot(snapshotId: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Authentication required.');
  const path = `sceneSnapshots/${snapshotId}`;
  try {
    await deleteDoc(doc(db, 'sceneSnapshots', snapshotId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
