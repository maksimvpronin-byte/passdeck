import { spawn } from 'node:child_process';
import path from 'node:path';
import { app } from 'electron';

import type { AutoTypeAction } from './auto-type-sequence';
import { PassDeckError } from './errors';

const MAX_INPUT = 512 * 1024;
const MAX_OUTPUT = 1024;

export function macNativeFailure(status: string): PassDeckError {
  switch (status) {
    case 'PERMISSION_REQUIRED':
      return new PassDeckError(
        'AUTO_TYPE_PERMISSION',
        'Разрешите PassDeck управление в «Системные настройки → Конфиденциальность и безопасность → Универсальный доступ».',
      );
    case 'NO_TARGET_WINDOW':
      return new PassDeckError('AUTO_TYPE_TARGET', 'Перейдите в целевое окно и повторите Auto-Type.');
    case 'TARGET_CHANGED':
      return new PassDeckError('AUTO_TYPE_TARGET_CHANGED', 'Активное окно сменилось. Ввод остановлен.');
    default:
      return new PassDeckError('AUTO_TYPE_FAILED', 'Не удалось отправить события Auto-Type в macOS.');
  }
}

export function runNativeAutoTypeMacOs(actions: AutoTypeAction[]): Promise<void> {
  const input = JSON.stringify({ ownerPid: process.pid, actions });
  if (Buffer.byteLength(input) > MAX_INPUT) {
    return Promise.reject(macNativeFailure('INVALID_REQUEST'));
  }
  const executable = app.isPackaged
    ? path.join(process.resourcesPath, 'passdeck-autotype-macos')
    : path.resolve(__dirname, '../../../build/passdeck-autotype-macos');

  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(macNativeFailure('TIMEOUT'));
    }, 15_000);
    const rejectAndStop = () => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(macNativeFailure('FAILED'));
    };
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (output.length > MAX_OUTPUT) rejectAndStop();
    });
    child.on('error', rejectAndStop);
    child.stdin.on('error', rejectAndStop);
    child.on('close', (code) => {
      clearTimeout(timer);
      const status = output.trim();
      if (code === 0 && status === 'EVENTS_DISPATCHED') {
        resolve();
      } else {
        reject(macNativeFailure(status));
      }
    });
    child.stdin.end(input, 'utf8');
  });
}
