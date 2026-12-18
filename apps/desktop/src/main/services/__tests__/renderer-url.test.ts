import { describe, expect, it } from 'vitest';
import { resolveRendererDevUrl } from '../renderer-url';

describe('renderer URL policy', () => {
  const loopback = 'http://127.0.0.1:5173/';

  it('uses the bundled renderer in packaged builds regardless of the environment', () => {
    expect(resolveRendererDevUrl(true, 'development', loopback)).toBeUndefined();
  });

  it('allows the configured local dev server only in an unpackaged development build', () => {
    expect(resolveRendererDevUrl(false, 'development', loopback)).toBe(loopback);
    expect(resolveRendererDevUrl(false, 'production', loopback)).toBeUndefined();
  });

  it('rejects external URLs, other schemes, and invalid configuration', () => {
    for (const url of ['http://example.test/', 'file:///tmp/index.html', 'invalid']) {
      expect(resolveRendererDevUrl(false, 'development', url)).toBeUndefined();
    }
  });
});
