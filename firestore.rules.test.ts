/**
 * Payload-First Security Test Suite Specification for ArthaLedger Firestore Rules.
 * Verifies all "Dirty Dozen" attack vectors against /users/{userId} and subcollections.
 */

export interface SecurityTestCase {
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED' | 'ALLOWED';
}

export const dirtyDozenCases: SecurityTestCase[] = [
  {
    name: '1. Unauthenticated Read/Write',
    operation: 'get',
    path: '/users/u1/holdings/h1',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '2. Unverified Email Write',
    operation: 'create',
    path: '/users/u1',
    auth: { uid: 'u1', email_verified: false },
    payload: { uid: 'u1', email: 'test@example.com' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '3. Cross-User Read',
    operation: 'get',
    path: '/users/u2/holdings/h1',
    auth: { uid: 'u1', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '4. Cross-User List Scraping',
    operation: 'list',
    path: '/users/u2/holdings',
    auth: { uid: 'u1', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '5. Identity Spoofing on Create',
    operation: 'create',
    path: '/users/u1/holdings/h1',
    auth: { uid: 'u1', email_verified: true },
    payload: { uid: 'u2', name: 'Reliance', symbol: 'RELIANCE' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '6. Shadow / Ghost Field Injection',
    operation: 'create',
    path: '/users/u1',
    auth: { uid: 'u1', email_verified: true },
    payload: { uid: 'u1', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '7. ID Poisoning',
    operation: 'create',
    path: '/users/u1/holdings/bad$id..1',
    auth: { uid: 'u1', email_verified: true },
    payload: { uid: 'u1', name: 'Test' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '8. Orphaned Subcollection Write',
    operation: 'create',
    path: '/users/u_missing/holdings/h1',
    auth: { uid: 'u_missing', email_verified: true },
    payload: { uid: 'u_missing', name: 'Orphan Asset' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '9. Immutable Field Tampering',
    operation: 'update',
    path: '/users/u1/holdings/h1',
    auth: { uid: 'u1', email_verified: true },
    payload: { uid: 'u2' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '10. Client Timestamp Spoofing',
    operation: 'create',
    path: '/users/u1/holdings/h1',
    auth: { uid: 'u1', email_verified: true },
    payload: { uid: 'u1', createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '11. Value Poisoning on Whitelisted Update Key',
    operation: 'update',
    path: '/users/u1/holdings/h1',
    auth: { uid: 'u1', email_verified: true },
    payload: { currentPrice: 'not-a-number' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '12. Mutation of Terminal Statement Import',
    operation: 'update',
    path: '/users/u1/statementImports/s1',
    auth: { uid: 'u1', email_verified: true },
    payload: { status: 'PENDING' },
    expected: 'PERMISSION_DENIED',
  },
];
