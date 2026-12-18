import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { globalShortcut, systemPreferences, type BrowserWindow } from 'electron';

import { parseAutoTypeSequence, type AutoTypeAction } from './auto-type-sequence';
import type { AutoTypeSelection } from '@passdeck/shared';
import { normalizeAutoTypeSelection } from './auto-type-selection';
import type { DatabaseService } from './database-service';
import { PassDeckError } from './errors';
import { runNativeAutoTypeMacOs } from './auto-type-macos';
import { AUTO_TYPE_TARGET_CHANGED_MARKER, AUTO_TYPE_WINDOWS_SCRIPT, encodeWindowsAutoTypeInput } from './auto-type-windows';

const execFileAsync = promisify(execFile);

export const AUTO_TYPE_SHORTCUT = 'CommandOrControl+Alt+A';
export const AUTO_TYPE_SHORTCUT_LABEL = process.platform === 'darwin' ? '⌘+⌥+A' : 'Ctrl+Alt+A';

interface ForegroundWindowInfo {
  handle: number;
  title: string;
  processId: number;
  processName: string;
}

function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

async function runPowerShell(script: string, input?: string): Promise<string> {
  const child = execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encodePowerShell(script),
    ],
    {
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    },
  );

  if (input !== undefined) {
    child.child.stdin?.on('error', () => {
      // The child may exit before consuming stdin. The callback reports failure.
    });
    child.child.stdin?.end(input, 'ascii');
  }

  const { stdout } = await child;
  return stdout.trim();
}

async function readForegroundWindow(): Promise<ForegroundWindowInfo> {
  const script = String.raw`
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PassDeckNative {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
'@
$handle = [PassDeckNative]::GetForegroundWindow()
$builder = New-Object Text.StringBuilder 2048
[PassDeckNative]::GetWindowText($handle, $builder, $builder.Capacity) | Out-Null
[uint32]$processIdValue = 0
[PassDeckNative]::GetWindowThreadProcessId($handle, [ref]$processIdValue) | Out-Null
$processName = ''
try { $processName = (Get-Process -Id $processIdValue -ErrorAction Stop).ProcessName } catch {}
[pscustomobject]@{
  handle = $handle.ToInt64()
  title = $builder.ToString()
  processId = [int]$processIdValue
  processName = $processName
} | ConvertTo-Json -Compress
`;

  const output = await runPowerShell(script);
  const parsed = JSON.parse(output) as Partial<ForegroundWindowInfo>;

  if (!parsed.handle || !parsed.processId) {
    throw new PassDeckError('AUTO_TYPE_TARGET', 'Не удалось определить активное окно.');
  }

  return {
    handle: parsed.handle,
    title: parsed.title?.trim() || 'Окно без заголовка',
    processId: parsed.processId,
    processName: parsed.processName?.trim() || 'unknown',
  };
}

async function sendActionsToWindows(
  target: ForegroundWindowInfo,
  actions: AutoTypeAction[],
): Promise<void> {
  let result: string;
  try {
    result = await runPowerShell(
      AUTO_TYPE_WINDOWS_SCRIPT,
      encodeWindowsAutoTypeInput(target.handle, actions),
    );
  } catch {
    // PowerShell diagnostics can contain submitted text. Do not surface them.
    throw new PassDeckError('AUTO_TYPE_FAILED', 'Не удалось выполнить Auto-Type в Windows.');
  }

  if (result.includes(AUTO_TYPE_TARGET_CHANGED_MARKER)) {
    throw new PassDeckError(
      'AUTO_TYPE_TARGET_CHANGED',
      'Целевое окно изменилось до начала Auto-Type. Повторите сочетание в нужном окне.',
    );
  }
}

export class AutoTypeService {
  private selectedSessionId: string | null = null;
  private selectedEntryId: string | null = null;
  private running = false;

  constructor(
    private readonly databases: DatabaseService,
    private readonly getMainWindow: () => BrowserWindow | null,
    private readonly allowMacAutoType: () => boolean,
  ) {}

  registerShortcut(): boolean {
    if (process.platform !== 'win32' && process.platform !== 'darwin') {
      return false;
    }

    return globalShortcut.register(AUTO_TYPE_SHORTCUT, () => {
      void this.runFromShortcut();
    });
  }

  unregisterShortcut(): void {
    globalShortcut.unregister(AUTO_TYPE_SHORTCUT);
  }

  setSelection(selection: AutoTypeSelection): void {
    const normalized = normalizeAutoTypeSelection(selection);
    this.selectedSessionId = normalized.sessionId;
    this.selectedEntryId = normalized.entryId;
  }

  private async runFromShortcut(): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;

    try {
      if (process.platform === 'darwin' && !this.allowMacAutoType()) {
        throw new PassDeckError(
          'AUTO_TYPE_DISABLED',
          'Auto-Type на macOS выключен. Его можно включить в настройках.',
        );
      }
      if (!this.selectedSessionId || !this.selectedEntryId) {
        throw new PassDeckError(
          'AUTO_TYPE_SELECTION',
          `Сначала выберите запись в PassDeck, затем перейдите в целевое окно и нажмите ${AUTO_TYPE_SHORTCUT_LABEL}.`,
        );
      }

      const payload = this.databases.getAutoTypePayload(
        this.selectedSessionId,
        this.selectedEntryId,
      );
      const actions = parseAutoTypeSequence(payload.sequence, payload);

      if (process.platform === 'darwin') {
        if (!systemPreferences.isTrustedAccessibilityClient(true)) {
          throw new PassDeckError(
            'AUTO_TYPE_PERMISSION',
            'Разрешите PassDeck в «Системные настройки → Конфиденциальность и безопасность → Универсальный доступ», затем повторите ⌘+⌥+A. После выдачи разрешения может потребоваться перезапуск приложения.',
          );
        }

        await runNativeAutoTypeMacOs(actions);
        return;
      }

      const target = await readForegroundWindow();

      if (target.processId === process.pid) {
        throw new PassDeckError(
          'AUTO_TYPE_TARGET',
          'Перейдите в окно сайта или приложения и нажмите Ctrl+Alt+A ещё раз.',
        );
      }

      await sendActionsToWindows(target, actions);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось выполнить Auto-Type.';
      const window = this.getMainWindow();

      if (window) {
        if (window.isMinimized()) {
          window.restore();
        }

        window.show();
        window.focus();
        window.webContents.send('autotype:error', message);
      }
    } finally {
      this.running = false;
    }
  }
}
