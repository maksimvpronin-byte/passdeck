import { describe, expect, it } from 'vitest';
import { macNativeFailure } from '../auto-type-macos';

describe('macOS Auto-Type native helper status', () => {
  it('reports missing permissions, missing target, and focus changes separately', () => {
    expect(macNativeFailure('PERMISSION_REQUIRED').code).toBe('AUTO_TYPE_PERMISSION');
    expect(macNativeFailure('NO_TARGET_WINDOW').code).toBe('AUTO_TYPE_TARGET');
    expect(macNativeFailure('TARGET_CHANGED').code).toBe('AUTO_TYPE_TARGET_CHANGED');
  });

  it('does not expose unexpected native output to the UI', () => {
    expect(macNativeFailure('dummy secret').message).not.toContain('dummy secret');
  });
});
