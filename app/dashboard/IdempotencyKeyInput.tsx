'use client';

import { useState } from 'react';

/** Stable per-form idempotency key so double submissions cannot duplicate money movements. */
export function IdempotencyKeyInput({ prefix = 'p4' }: { prefix?: string }) {
  const [key] = useState(() => `${prefix}-${crypto.randomUUID()}`);
  return <input type="hidden" name="idempotency_key" value={key} />;
}
