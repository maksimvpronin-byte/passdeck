import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { PassDeckError } from './errors';

type TrustedFrame = { url: string };
type TrustedContents = { mainFrame: TrustedFrame };

export function isTrustedIpcSender(
  sender: TrustedContents,
  frame: TrustedFrame | null | undefined,
  expected: TrustedContents | undefined,
  rendererUrl: string,
): boolean {
  return expected !== undefined && sender === expected &&
    frame === expected.mainFrame && frame.url === rendererUrl;
}

export function requireTrustedIpcSender(
  event: IpcMainInvokeEvent,
  expected: WebContents | undefined,
  rendererUrl: string,
): void {
  if (!expected || expected.isDestroyed() ||
      !isTrustedIpcSender(event.sender, event.senderFrame, expected, rendererUrl)) {
    throw new PassDeckError('IPC_FORBIDDEN', 'Запрос не из доверенного окна PassDeck.');
  }
}
