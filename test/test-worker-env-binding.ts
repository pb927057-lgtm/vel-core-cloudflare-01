import assert from 'node:assert/strict';
import { toCloudflareEnv, type VelWorkerEnv } from '../cloudflare/worker';

const d1Binding = {
  prepare: (query: string) => ({ query }),
  batch: async () => [],
  exec: async () => ({ count: 0 })
};
const env: VelWorkerEnv = {
  FIREBASE_PROJECT_ID: 'proyecto-vel',
  FIREBASE_SERVICE_ACCOUNT: 'test-secret-not-a-real-credential',
  VEL_DB: d1Binding
};

const adapted = toCloudflareEnv(env);
assert.strictEqual(adapted, env, 'The original Worker env object must be preserved');
assert.strictEqual(adapted.VEL_DB, d1Binding, 'The D1 binding object must not be discarded');
assert.equal(adapted.FIREBASE_PROJECT_ID, 'proyecto-vel');
assert.equal(adapted.FIREBASE_SERVICE_ACCOUNT, 'test-secret-not-a-real-credential');

console.log('✓ Worker environment preserves D1 object bindings and string secrets.');
