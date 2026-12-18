import { describe, expect, it } from 'vitest';

import {
  AUTO_TYPE_TARGET_CHANGED_MARKER,
  AUTO_TYPE_WINDOWS_SCRIPT,
  encodeWindowsAutoTypeInput,
} from '../auto-type-windows';

describe('Windows Auto-Type target handling', () => {
  it('does not restore, resize or activate the target window', () => {
    const input = encodeWindowsAutoTypeInput(12345, [
      { kind: 'text', value: 'max' },
      { kind: 'key', value: 'TAB' },
      { kind: 'text', value: 'secret' },
      { kind: 'key', value: 'ENTER' },
    ]);

    const script = AUTO_TYPE_WINDOWS_SCRIPT;
    expect(script).toContain('[Console]::In.ReadToEnd()');
    expect(script).toMatch(/foreach \(\$action in \$inputData.actions\) \{\s+if \(\[PassDeckNative\]::GetForegroundWindow\(\)/);
    expect(script).not.toContain('12345');
    expect(script).not.toContain('secret');
    const parsed = JSON.parse(input) as { targetHandle: number; actions: { value: string }[] };
    expect(parsed.targetHandle).toBe(12345);
    expect(Buffer.from(parsed.actions[2]?.value ?? '', 'base64').toString()).toBe('secret');
    expect(script).toContain(AUTO_TYPE_TARGET_CHANGED_MARKER);
    expect(script).not.toContain('ShowWindow');
    expect(script).not.toContain('SetForegroundWindow');
    expect(script).not.toContain('SW_RESTORE');
  });
});
