import { describe, expect, it } from 'vitest';
import { isTrustedIpcSender } from '../ipc-trust';

describe('PassDeck IPC sender policy', () => {
  const page = 'file:///PassDeck/resources/app.asar/dist/renderer/index.html';

  it('accepts exactly the current window and its verified top frame', () => {
    const self = { mainFrame: { url: page } };
    expect(isTrustedIpcSender(self, self.mainFrame, self, page)).toBe(true);
  });

  it('rejects other windows, subframes, unloaded senders and unexpected pages', () => {
    const self = { mainFrame: { url: page } };
    const other = { mainFrame: { url: page } };
    expect(isTrustedIpcSender(other, other.mainFrame, self, page)).toBe(false);
    expect(isTrustedIpcSender(self, other.mainFrame, self, page)).toBe(false);
    expect(isTrustedIpcSender(self, null, self, page)).toBe(false);
    expect(isTrustedIpcSender(self, self.mainFrame, undefined, page)).toBe(false);
    self.mainFrame.url = 'https://different.example/';
    expect(isTrustedIpcSender(self, self.mainFrame, self, page)).toBe(false);
  });
});
