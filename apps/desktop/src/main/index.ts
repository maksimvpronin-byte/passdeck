import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell, Tray, Menu } from 'electron';
import type { Rectangle } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AUTO_TYPE_SHORTCUT_LABEL,
  AutoTypeService,
} from './services/auto-type-service';
import { DatabaseService } from './services/database-service';
import { SettingsStore } from './services/settings-store';
import { registerIpc } from './ipc';
import { requireTrustedIpcSender } from './services/ipc-trust';
import { toApiError } from './services/errors';
import { resolveRendererDevUrl } from './services/renderer-url';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let shutdownInProgress = false;
let settings: SettingsStore;
let databases: DatabaseService;
let autoType: AutoTypeService;
let windowBoundsPersistTimer: NodeJS.Timeout | null = null;

const gotLock = app.requestSingleInstanceLock();
const WINDOW_BOUNDS_PERSIST_DELAY_MS = 500;

const rendererPath = path.join(__dirname, '../renderer/index.html');
const rendererDevUrl = resolveRendererDevUrl(
  app.isPackaged, process.env.NODE_ENV, process.env.VITE_DEV_SERVER_URL,
);
const rendererUrl = rendererDevUrl ?? pathToFileURL(rendererPath).href;
const getTrustedContents = () => mainWindow?.webContents;

function createWindow(): BrowserWindow {
  const bounds = settings.get().windowBounds;
  const window = new BrowserWindow({
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 800,
    ...(bounds?.x !== undefined ? { x: bounds.x } : {}),
    ...(bounds?.y !== undefined ? { y: bounds.y } : {}),
    minWidth: 920,
    minHeight: 620,
    show: false,
    backgroundColor: '#0b1220',
    title: 'PassDeck',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-redirect', (event) => event.preventDefault());

  window.once('ready-to-show', () => window.show());
  window.on('resize', () => scheduleWindowBoundsPersist(window));
  window.on('move', () => scheduleWindowBoundsPersist(window));
  window.on('close', (event) => {
    if (isQuitting) {
      return;
    }
    if (settings.get().closeBehavior === 'tray') {
      event.preventDefault();
      void flushWindowBounds(window);
      window.hide();
      return;
    }
    event.preventDefault();
    void gracefulQuit();
  });

  if (rendererDevUrl) {
    void window.loadURL(rendererDevUrl);
  } else {
    void window.loadFile(rendererPath);
  }

  return window;
}

function readableWindowBounds(window: BrowserWindow): Rectangle | null {
  if (window.isDestroyed() || window.isMinimized() || window.isMaximized()) {
    return null;
  }
  return window.getBounds();
}

function scheduleWindowBoundsPersist(window: BrowserWindow): void {
  const bounds = readableWindowBounds(window);
  if (!bounds) {
    return;
  }
  if (windowBoundsPersistTimer) {
    clearTimeout(windowBoundsPersistTimer);
  }
  windowBoundsPersistTimer = setTimeout(() => {
    windowBoundsPersistTimer = null;
    void settings.update({ windowBounds: bounds });
  }, WINDOW_BOUNDS_PERSIST_DELAY_MS);
  windowBoundsPersistTimer.unref();
}

async function flushWindowBounds(window: BrowserWindow | null): Promise<void> {
  if (windowBoundsPersistTimer) {
    clearTimeout(windowBoundsPersistTimer);
    windowBoundsPersistTimer = null;
  }
  if (!window) {
    return;
  }
  const bounds = readableWindowBounds(window);
  if (bounds) {
    await settings.update({ windowBounds: bounds });
  }
}

function createTray(): void {
  if (tray) {
    return;
  }

  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '../../build/icon.png');
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
  tray.setToolTip('PassDeck');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: 'Показать PassDeck',
        click: () => {
          mainWindow?.show();
          mainWindow?.focus();
        },
      },
      {
        label: 'Заблокировать все базы',
        click: () => {
          void databases.lockAll().catch((error: unknown) => {
            const result = toApiError(error);
            dialog.showErrorBox('PassDeck', result.error?.message ?? 'Не удалось сохранить базу.');
          }).finally(() => {
            mainWindow?.webContents.send('database:locked');
          });
        },
      },
      { type: 'separator' },
      {
        label: 'Выход',
        click: () => void gracefulQuit(),
      },
    ]),
  );
  tray.on('double-click', () => mainWindow?.show());
}

function shouldShowTray(): boolean {
  return process.platform !== 'darwin' || settings.get().closeBehavior === 'tray';
}

function syncTray(): void {
  if (shouldShowTray()) {
    createTray();
    return;
  }

  tray?.destroy();
  tray = null;
}

async function gracefulQuit(): Promise<void> {
  if (shutdownInProgress) {
    return;
  }
  shutdownInProgress = true;
  try {
    await flushWindowBounds(mainWindow);
    await databases.shutdown();
    isQuitting = true;
    app.quit();
  } catch (error) {
    shutdownInProgress = false;
    const apiError = toApiError(error);
    mainWindow?.show();
    const messageBoxOptions = {
      type: 'error' as const,
      title: 'PassDeck — ошибка сохранения',
      message: apiError.error?.message ?? 'Не удалось сохранить одну из открытых баз.',
      detail:
        apiError.error?.details ?? 'Приложение не будет закрыто, чтобы не потерять изменения.',
      buttons: ['Закрыть'],
      defaultId: 0,
      noLink: true,
    };
    if (mainWindow) {
      await dialog.showMessageBox(mainWindow, messageBoxOptions);
    } else {
      await dialog.showMessageBox(messageBoxOptions);
    }
  }
}

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(async () => {
    settings = new SettingsStore();
    await settings.init();
    databases = new DatabaseService(settings);
    autoType = new AutoTypeService(databases, () => mainWindow, () => settings.get().macAutoTypeEnabled);
    if (settings.get().restoreTabs) {
      await databases.restoreLockedTabs(settings.get().lastOpenDatabases);
    }
    registerIpc(settings, databases, autoType, getTrustedContents, rendererUrl, syncTray);
    ipcMain.handle('app:quit', async (event) => {
      try {
        requireTrustedIpcSender(event, getTrustedContents(), rendererUrl);
        await gracefulQuit();
        return { ok: true, data: null };
      } catch (error) {
        return toApiError(error);
      }
    });
    mainWindow = createWindow();
    syncTray();
    const shortcutRegistered = autoType.registerShortcut();
    if (
      (process.platform === 'win32' || process.platform === 'darwin') &&
      !shortcutRegistered
    ) {
      mainWindow.webContents.once('did-finish-load', () => {
        mainWindow?.webContents.send(
          'autotype:error',
          `Не удалось зарегистрировать ${AUTO_TYPE_SHORTCUT_LABEL}. Возможно, сочетание занято другим приложением.`,
        );
      });
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createWindow();
      } else {
        mainWindow?.show();
      }
    });
  });

  app.on('will-quit', () => {
    autoType?.unregisterShortcut();
  });

  app.on('before-quit', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      void gracefulQuit();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && settings?.get().closeBehavior !== 'tray') {
      void gracefulQuit();
    }
  });
}
