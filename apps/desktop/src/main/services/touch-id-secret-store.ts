import { app, safeStorage, systemPreferences } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export type TouchIdAvailability = {
  available: boolean;
  reason?: string;
};

export interface TouchIdSecretStore {
  availability(): TouchIdAvailability;
  hasStoredPassword(filePath: string): Promise<boolean>;
  storePassword(filePath: string, password: string): Promise<void>;
  getPassword(filePath: string): Promise<string>;
  forget(filePath: string): Promise<void>;
}

export class ElectronTouchIdSecretStore implements TouchIdSecretStore {
  availability(): TouchIdAvailability {
    if (process.platform !== 'darwin') {
      return { available: false, reason: 'Touch ID доступен только на macOS.' };
    }
    if (!safeStorage.isEncryptionAvailable()) {
      return { available: false, reason: 'safeStorage недоступен.' };
    }
    if (!systemPreferences.canPromptTouchID()) {
      return { available: false, reason: 'Touch ID недоступен или не настроен в macOS.' };
    }
    return { available: true };
  }

  async storePassword(filePath: string, password: string): Promise<void> {
    await systemPreferences.promptTouchID('Включить разблокировку PassDeck через Touch ID');
    const encrypted = safeStorage.encryptString(password);
    await fs.mkdir(this.storageDir(), { recursive: true, mode: 0o700 });
    const target = this.passwordFile(filePath);
    const pending = `${target}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(pending, encrypted, { flag: 'wx', mode: 0o600 });
      await fs.rename(pending, target);
    } finally {
      await fs.rm(pending, { force: true }).catch(() => undefined);
    }
  }

  async getPassword(filePath: string): Promise<string> {
    await systemPreferences.promptTouchID('Разблокировать PassDeck через Touch ID');
    const encrypted = await fs.readFile(this.passwordFile(filePath));
    return safeStorage.decryptString(encrypted);
  }

  async forget(filePath: string): Promise<void> {
    await fs.rm(this.passwordFile(filePath), { force: true });
  }

  async hasStoredPassword(filePath: string): Promise<boolean> {
    try {
      await fs.access(this.passwordFile(filePath));
      return true;
    } catch {
      return false;
    }
  }

  private storageDir(): string {
    return path.join(app.getPath('userData'), 'touch-id');
  }

  private passwordFile(filePath: string): string {
    const key = createHash('sha256').update(path.resolve(filePath)).digest('hex');
    return path.join(this.storageDir(), `${key}.bin`);
  }
}
