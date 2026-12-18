import { clipboard, dialog, ipcMain } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type {
  AppSettings,
  ApiResult,
  AutoTypeSelection,
  CopySecretRequest,
  CreateDatabaseRequest,
  CreateGroupRequest,
  MoveEntryRequest,
  MoveGroupRequest,
  OpenDatabaseRequest,
  SaveEntryRequest,
} from '@passdeck/shared';
import type { AutoTypeService } from './services/auto-type-service';
import type { DatabaseService } from './services/database-service';
import { requireTrustedIpcSender } from './services/ipc-trust';
import { toApiError } from './services/errors';
import type { SettingsStore } from './services/settings-store';
import { TouchIdService } from './services/touch-id-service';

type IpcHandler<T, Args extends unknown[]> = (...args: Args) => T | Promise<T>;

function asApiHandler<T, Args extends unknown[]>(
  handler: IpcHandler<T, Args>,
): (_event: IpcMainInvokeEvent, ...args: Args) => Promise<ApiResult<T>> {
  return async (_event, ...args) => {
    try {
      return { ok: true, data: await handler(...args) };
    } catch (error) {
      return toApiError(error);
    }
  };
}

export function registerIpc(
  settings: SettingsStore,
  databases: DatabaseService,
  autoType: AutoTypeService,
  getTrustedContents: () => WebContents | undefined,
  rendererUrl: string,
  onSettingsUpdated?: (settings: AppSettings) => void,
): void {
  const touchId = new TouchIdService();
  const handle = <Result, Args extends unknown[]>(
    channel: string,
    callback: (event: IpcMainInvokeEvent, ...args: Args) => Result,
  ): void => {
    ipcMain.handle(channel, (event, ...args: Args) => {
      requireTrustedIpcSender(event, getTrustedContents(), rendererUrl);
      return callback(event, ...args);
    });
  };

  handle(
    'touchid:status',
    asApiHandler((filePath?: string) => touchId.status(filePath)),
  );

  handle(
    'touchid:store-password',
    asApiHandler(async (sessionId: string, password: string) => {
      const filePath = await databases.verifyMasterPassword(sessionId, password);
      await touchId.storePassword(filePath, password);
      return null;
    }),
  );

  handle(
    'touchid:forget',
    asApiHandler(async (filePath: string) => {
      await touchId.forget(filePath);
      return null;
    }),
  );

  handle(
    'touchid:open',
    asApiHandler(async (filePath: string) => {
      const password = await touchId.getPassword(filePath);
      return databases.openDatabase({ path: filePath, password });
    }),
  );

  handle(
    'touchid:unlock',
    asApiHandler(async (sessionId: string) => {
      const currentView = databases.getView(sessionId);
      const password = await touchId.getPassword(currentView.path);
      return databases.unlockDatabase(sessionId, password);
    }),
  );

  handle('settings:get', () => settings.get());
  handle('settings:update', async (_event, patch: Partial<AppSettings>) => {
    const next = await settings.update(patch);
    onSettingsUpdated?.(next);
    return next;
  });

  handle('dialog:open', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Открыть базу KDBX',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'KeePass database', extensions: ['kdbx'] }],
    });
    return result.canceled ? [] : result.filePaths;
  });

  handle('dialog:create', async (_event, defaultName: string) => {
    const result = await dialog.showSaveDialog({
      title: 'Создать базу KDBX',
      defaultPath: defaultName,
      filters: [{ name: 'KeePass database', extensions: ['kdbx'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    return result.canceled ? null : (result.filePath ?? null);
  });

  handle('database:list', () => databases.listViews());
  handle(
    'database:get',
    asApiHandler((sessionId: string) => databases.getView(sessionId)),
  );
  handle(
    'database:open',
    asApiHandler((request: OpenDatabaseRequest) => databases.openDatabase(request)),
  );
  handle(
    'database:create',
    asApiHandler((request: CreateDatabaseRequest) => databases.createDatabase(request)),
  );
  handle(
    'database:save',
    asApiHandler((sessionId: string) => databases.saveDatabase(sessionId)),
  );
  handle(
    'database:save-entry',
    asApiHandler((request: SaveEntryRequest) => databases.saveEntry(request)),
  );
  handle(
    'database:delete-entry',
    asApiHandler((sessionId: string, entryId: string) => databases.deleteEntry(sessionId, entryId)),
  );
  handle(
    'database:create-group',
    asApiHandler((request: CreateGroupRequest) => databases.createGroup(request)),
  );
  handle(
    'database:delete-group',
    asApiHandler((sessionId: string, groupId: string) => databases.deleteGroup(sessionId, groupId)),
  );
  handle(
    'database:move-entry',
    asApiHandler((request: MoveEntryRequest) => databases.moveEntry(request)),
  );
  handle(
    'database:move-group',
    asApiHandler((request: MoveGroupRequest) => databases.moveGroup(request)),
  );

  handle(
    'database:lock',
    asApiHandler((sessionId: string) => databases.lockDatabase(sessionId)),
  );
  handle(
    'database:unlock',
    asApiHandler((sessionId: string, password: string) => databases.unlockDatabase(sessionId, password)),
  );
  handle(
    'database:close',
    asApiHandler(async (sessionId: string) => {
      await databases.closeDatabase(sessionId);
      return null;
    }),
  );
  handle(
    'database:force-read-write',
    asApiHandler((sessionId: string) => databases.forceReadWrite(sessionId)),
  );
  handle(
    'database:reveal-password',
    asApiHandler((sessionId: string, entryId: string) =>
      databases.revealPassword(sessionId, entryId),
    ),
  );

  handle(
    'database:reveal-custom-field',
    asApiHandler((sessionId: string, entryId: string, key: string) =>
      databases.revealCustomField(sessionId, entryId, key),
    ),
  );

  handle(
    'database:add-attachments',
    asApiHandler(async (sessionId: string, entryId: string) => {
      const result = await dialog.showOpenDialog({
        title: 'Добавить вложения',
        properties: ['openFile', 'multiSelections'],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return databases.getView(sessionId);
      }
      return databases.addAttachments(sessionId, entryId, result.filePaths);
    }),
  );

  handle(
    'database:export-attachment',
    asApiHandler(async (sessionId: string, entryId: string, name: string) => {
      const result = await dialog.showSaveDialog({
        title: 'Сохранить вложение',
        defaultPath: name,
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (result.canceled || !result.filePath) {
        return false;
      }
      await databases.exportAttachment(sessionId, entryId, name, result.filePath);
      return true;
    }),
  );

  handle(
    'database:delete-attachment',
    asApiHandler((sessionId: string, entryId: string, name: string) =>
      databases.deleteAttachment(sessionId, entryId, name),
    ),
  );

  handle(
    'autotype:set-selection',
    asApiHandler((selection: AutoTypeSelection) => {
      autoType.setSelection(selection);
      return null;
    }),
  );
  handle(
    'clipboard:copy',
    asApiHandler(async (request: CopySecretRequest) => {
      await clipboard.writeText(request.value);
      const currentValue = request.value;
      const appSettings = settings.get();
      const seconds =
        request.kind === 'password' || request.kind === 'custom'
          ? appSettings.clipboardPasswordSeconds
          : request.kind === 'username'
            ? appSettings.clipboardUsernameSeconds
            : 0;
      if (seconds > 0) {
        const timer = setTimeout(() => {
          void clipboard
            .readText()
            .then((text) => {
              if (text === currentValue) {
                clipboard.clear();
              }
            })
            .catch(() => undefined);
        }, seconds * 1000);
        timer.unref();
      }
      return null;
    }),
  );

  handle(
    'app:lock-all',
    asApiHandler(async () => {
      await databases.lockAll();
      return null;
    }),
  );
}
