import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialBusiness } from '../lib/onboarding.mjs';

test('retries only recognized transaction conflicts with separate RPC calls', async () => {
  for (const code of ['P1001', '40001']) {
    let calls = 0;
    const client = { rpc: async (name, args) => {
      assert.equal(name, 'create_merchant_organization'); assert.equal(args.business_name, 'Business');
      return ++calls === 1 ? { error: { code } } : { error: null, data: 'id' };
    }};
    assert.equal((await createInitialBusiness(client, 'Business')).data, 'id');
    assert.equal(calls, 2);
  }
});
test('does not retry mismatched inputs or unrelated uniqueness errors; limits retries', async () => {
  for (const code of ['P1002', 'P1003', '23505']) {
    let calls = 0;
    const result = await createInitialBusiness({ rpc: async () => { calls++; return { error: { code } }; } }, 'Business');
    assert.equal(result.error.code, code); assert.equal(calls, 1);
  }
  let calls = 0;
  const result = await createInitialBusiness({ rpc: async () => { calls++; return { error: { code: '40001' } }; } }, 'Business');
  assert.equal(result.error.code, 'RETRY_EXHAUSTED'); assert.equal(calls, 3);
});
