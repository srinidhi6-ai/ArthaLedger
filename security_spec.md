# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **User Isolation**: Every document in `/users/{userId}` and its subcollections (`holdings`, `snapshots`, `statementImports`, `recommendations`) belongs strictly to `userId` (`request.auth.uid == userId && data.uid == request.auth.uid`). No cross-user reads or writes are allowed.
2. **Master Gate**: Subcollection documents cannot be created or updated unless the parent `/users/{userId}` document exists.
3. **Strict Identity & Email Verification**: All reads and writes require `request.auth != null` and `request.auth.token.email_verified == true`.
4. **Immutable Ownership & Creation Timestamps**: `uid` and `createdAt` cannot change after creation. `createdAt == request.time` on create; `updatedAt == request.time` on update.
5. **Terminal Audit Logs**: `statementImports` and `recommendations` are immutable audit/report records once created (`status == 'APPLIED'` cannot be mutated).
6. **Bounded Strings & Arrays**: All strings have explicit `.size()` caps, IDs match `^[a-zA-Z0-9_\-]+$`, and arrays (`indiaActions`, `usActions`, `globalActions`, `sources`) are capped at `<= 8` items with element type checks.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: `get /users/u1/holdings/h1` with `auth = null`.
2. **Unverified Email Write**: `create /users/u1` with `auth = { uid: 'u1', token: { email_verified: false } }`.
3. **Cross-User Read**: `get /users/u2/holdings/h1` as `u1`.
4. **Cross-User List Scraping**: `list /users/u2/holdings` as `u1`.
5. **Identity Spoofing on Create**: `create /users/u1/holdings/h1` as `u1` with `data.uid = 'u2'`.
6. **Shadow / Ghost Field Injection**: `create /users/u1` as `u1` including `isAdmin: true`.
7. **ID Poisoning**: `create /users/u1/holdings/bad$id..1` or 500-char ID.
8. **Orphaned Subcollection Write**: `create /users/u1/holdings/h1` when `/users/u1` parent document does not exist.
9. **Immutable Field Tampering**: `update /users/u1/holdings/h1` changing `uid` or `createdAt`.
10. **Client Timestamp Spoofing**: `create /users/u1/holdings/h1` with `createdAt` set to a past timestamp instead of `request.time`.
11. **Value Poisoning on Whitelisted Update Key**: `update /users/u1/holdings/h1` with `currentPrice: "not-a-number"` or 500-char `symbol`.
12. **Unbounded Array / Mutation of Terminal Statement Import**: `create /users/u1/recommendations/r1` with 20 `indiaActions` items, or `update /users/u1/statementImports/s1`.
