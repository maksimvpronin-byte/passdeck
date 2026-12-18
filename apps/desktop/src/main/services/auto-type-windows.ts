import { escapeSendKeysLiteral, type AutoTypeAction } from './auto-type-sequence';

export const AUTO_TYPE_TARGET_CHANGED_MARKER = '__PASSDECK_TARGET_CHANGED__';

export function encodeWindowsAutoTypeInput(
  targetHandle: number,
  actions: AutoTypeAction[],
): string {
  return JSON.stringify({
    targetHandle,
    actions: actions.map((action) => action.kind === 'text'
      ? { kind: 'text', value: Buffer.from(escapeSendKeysLiteral(action.value), 'utf8').toString('base64') }
      : action),
  });
}

// This script is static: only the stdin pipe carries credentials.
export const AUTO_TYPE_WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class PassDeckNative {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@

$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$target = [IntPtr]::new([long]$inputData.targetHandle)

foreach ($action in $inputData.actions) {
  if ([PassDeckNative]::GetForegroundWindow() -ne $target) {
    Write-Output '__PASSDECK_TARGET_CHANGED__'
    exit 0
  }

  switch ($action.kind) {
    'text' {
      $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($action.value))
      [System.Windows.Forms.SendKeys]::SendWait($text)
    }
    'key' {
      if ($action.value -eq 'TAB') { [System.Windows.Forms.SendKeys]::SendWait('{TAB}') }
      elseif ($action.value -eq 'ENTER') { [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }
      else { throw 'Unknown Auto-Type key' }
    }
    'delay' { Start-Sleep -Milliseconds ([int]$action.milliseconds) }
    default { throw 'Unknown Auto-Type action' }
  }
  Start-Sleep -Milliseconds 40
}
`;
