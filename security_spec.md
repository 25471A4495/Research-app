# Firestore Security Specification

## Data Invariants
1. Default-deny catch-all: every path outside explicitly declared collections denies read and write.
2. Strict ownership: `/users/{userId}`, `/savedItems/{itemId}`, and `/sceneSnapshots/{snapshotId}` may only be read, listed, created, updated, or deleted by the authenticated owner (`request.auth.uid == ownerId`).
3. Verified email required on all write operations (`request.auth.token.email_verified == true`).
4. Immutable ownership & creation timestamps: `ownerId` and `createdAt` can never change on update.
5. Server timestamp integrity: `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
6. Strict schema keys: `hasAll` + `hasOnly` on create; action-based `affectedKeys().hasOnly(...)` on update.
7. Bounded arrays (`<= 10` items) and mandatory `.size()` bounds on every string field.
8. Path ID hardening: `isValidId(docId)` on single-document `get`, `create`, `update`, `delete` operations.

## Dirty Dozen Adversarial Payloads
1. Unauthenticated write to `/savedItems/item1` -> `PERMISSION_DENIED`.
2. Verified user spoofing `ownerId: "other-uid"` on create -> `PERMISSION_DENIED`.
3. Shadow/ghost field `{ ..., isAdmin: true }` on `/users/{uid}` create -> `PERMISSION_DENIED`.
4. Unverified email (`email_verified: false`) writing `/savedItems/item2` -> `PERMISSION_DENIED`.
5. Client-forged `createdAt` timestamp on create -> `PERMISSION_DENIED`.
6. Owner mutating `ownerId` during `/savedItems/{id}` update -> `PERMISSION_DENIED`.
7. Owner mutating `createdAt` during `/sceneSnapshots/{id}` update -> `PERMISSION_DENIED`.
8. Unbounded array (`tags` with 15 items) -> `PERMISSION_DENIED`.
9. Oversized string (`content` > 16000 chars) -> `PERMISSION_DENIED`.
10. Invalid document ID containing spaces or > 128 chars -> `PERMISSION_DENIED`.
11. Non-owner calling `get` on `/savedItems/{otherItemId}` -> `PERMISSION_DENIED`.
12. Unscoped `list` query lacking `where('ownerId', '==', uid)` -> `PERMISSION_DENIED`.
