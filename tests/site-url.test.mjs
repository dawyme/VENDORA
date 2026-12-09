import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteOrigin } from '../lib/site-url.mjs';

test('auth redirects use only a configured secure origin', () => {
  const old = { url: process.env.NEXT_PUBLIC_SITE_URL, node: process.env.NODE_ENV };
  try {
    process.env.NODE_ENV = 'production';
    process.env.NEXT_PUBLIC_SITE_URL = 'https://vendora.example';
    assert.equal(siteOrigin(), 'https://vendora.example');
    for (const url of ['http://vendora.example', 'http://localhost:3000', 'https://user:pass@vendora.example', 'https://vendora.example/path', 'https://vendora.example/?x=1', 'javascript:alert(1)', 'bad']) {
      process.env.NEXT_PUBLIC_SITE_URL = url;
      assert.throws(siteOrigin, undefined, url);
    }
    process.env.NODE_ENV = 'development';
    process.env.NEXT_PUBLIC_SITE_URL = 'http://localhost:3000';
    assert.equal(siteOrigin(), 'http://localhost:3000');
  } finally {
    if (old.url === undefined) delete process.env.NEXT_PUBLIC_SITE_URL; else process.env.NEXT_PUBLIC_SITE_URL = old.url;
    if (old.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = old.node;
  }
});
