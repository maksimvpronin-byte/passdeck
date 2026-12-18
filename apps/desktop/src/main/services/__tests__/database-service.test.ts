import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseService } from '../database-service';
import { KdbxOperations } from '../kdbx-operations';
import type { PassDeckError } from '../errors';
import type { SettingsStore } from '../settings-store';

const temporaryDirectories: string[] = [];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => { resolve = ready; });
  return { promise, resolve };
}

async function createHarness() {
  const root = await mkdtemp(path.join(tmpdir(), 'passdeck-test-'));
  temporaryDirectories.push(root);
  const backupDir = path.join(root, 'backups');
  const recoveryDir = path.join(root, 'recovery');
  const forgottenDatabases: string[] = [];
  const settings = {
    backupDir,
    recoveryDir,
    get: () => ({
      recoveryEnabled: false,
    }),
    rememberDatabase: () => Promise.resolve(),
    forgetDatabase: (filePath: string) => {
      forgottenDatabases.push(filePath);
      return Promise.resolve();
    },
    setLastOpenDatabases: () => Promise.resolve(),
  } as unknown as SettingsStore;
  return { root, backupDir, forgottenDatabases, settings, service: new DatabaseService(settings) };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('DatabaseService', () => {
  it('returns a friendly error and forgets a missing database file', async () => {
    const { root, forgottenDatabases, service } = await createHarness();
    const filePath = path.join(root, 'Missing.kdbx');

    await expect(
      service.openDatabase({ path: filePath, password: 'PassDeck-Demo-2026!' }),
    ).rejects.toMatchObject({
      code: 'DATABASE_FILE_MISSING',
      message: 'Файл базы не найден. Возможно, он был перемещён или удалён.',
      details: filePath,
    } satisfies Partial<PassDeckError>);
    expect(forgottenDatabases).toEqual([filePath]);
  });

  it('skips and forgets missing databases during locked tab restore', async () => {
    const { root, forgottenDatabases, service } = await createHarness();
    const filePath = path.join(root, 'Missing.kdbx');

    await service.restoreLockedTabs([filePath]);

    expect(service.listViews()).toHaveLength(0);
    expect(forgottenDatabases).toEqual([filePath]);
  });

  it('creates, edits, saves, locks and reopens a KDBX 4.1 database', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'Demo.kdbx');
    const password = 'PassDeck-Demo-2026!';

    const created = await service.createDatabase({ path: filePath, password, name: 'Demo' });
    expect(created.locked).toBe(false);
    expect(created.groups.length).toBeGreaterThan(0);

    const groupId = created.groups[0]?.id;
    expect(groupId).toBeTruthy();
    const changed = await service.saveEntry({
      sessionId: created.sessionId,
      groupId: groupId!,
      title: 'Example account',
      username: 'demo-user',
      password: 'correct horse battery staple',
      url: 'https://example.test',
      notes: 'Synthetic test data',
      tags: ['demo', 'test'],
      favorite: true,
      expires: false,
    });
    expect(changed.dirty).toBe(true);
    expect(changed.entries).toHaveLength(1);
    await service.saveDatabase(created.sessionId);

    expect(service.revealPassword(created.sessionId, changed.entries[0]!.id)).toBe(
      'correct horse battery staple',
    );
    expect(service.getAutoTypePayload(created.sessionId, changed.entries[0]!.id)).toEqual({
      title: 'Example account',
      username: 'demo-user',
      password: 'correct horse battery staple',
      url: 'https://example.test',
      sequence: '{USERNAME}{TAB}{PASSWORD}{ENTER}',
    });

    const locked = await service.lockDatabase(created.sessionId);
    expect(locked.locked).toBe(true);
    const unlocked = await service.unlockDatabase(created.sessionId, password);
    expect(unlocked.entries[0]?.title).toBe('Example account');
    expect(unlocked.entries[0]?.username).toBe('demo-user');

    await service.closeDatabase(created.sessionId);

    const second = await createHarness();
    const reopened = await second.service.openDatabase({ path: filePath, password });
    expect(reopened.entries[0]?.title).toBe('Example account');
    expect(reopened.entries[0]?.favorite).toBe(true);
    await second.service.closeDatabase(reopened.sessionId);
  }, 30_000);

  it('can force a read-only database back to writable when its lock is stale', async () => {
    const { root, service, settings } = await createHarness();
    const filePath = path.join(root, 'Readonly.kdbx');
    const password = 'PassDeck-Readonly-2026!';
    const created = await service.createDatabase({ path: filePath, password, name: 'Readonly' });
    await service.saveDatabase(created.sessionId);

    const secondService = new DatabaseService(settings);
    const readOnly = await secondService.openDatabase({ path: filePath, password });
    expect(readOnly.readOnly).toBe(true);
    await expect(
      secondService.saveEntry({
        sessionId: readOnly.sessionId,
        groupId: readOnly.groups[0]!.id,
        title: 'Blocked',
        username: '',
        password: '',
        url: '',
        notes: '',
        tags: [],
        favorite: false,
        expires: false,
      }),
    ).rejects.toThrow('только для чтения');

    const writable = await secondService.forceReadWrite(readOnly.sessionId);
    expect(writable.readOnly).toBe(false);
    const changed = await secondService.saveEntry({
      sessionId: writable.sessionId,
      groupId: writable.groups[0]!.id,
      title: 'Writable again',
      username: '',
      password: '',
      url: '',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
    });
    expect(changed.entries[0]?.title).toBe('Writable again');

    await secondService.closeDatabase(writable.sessionId);
    await service.closeDatabase(created.sessionId);
  }, 30_000);

  it('stores, masks, reveals and preserves protected custom fields', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'CustomFields.kdbx');
    const password = 'PassDeck-Custom-Fields-2026!';
    const created = await service.createDatabase({
      path: filePath,
      password,
      name: 'Custom fields',
    });
    const groupId = created.groups[0]!.id;

    const changed = await service.saveEntry({
      sessionId: created.sessionId,
      groupId,
      title: 'Service account',
      username: 'svc-passdeck',
      password: 'entry-password',
      url: 'https://example.test',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
      customFields: [
        { key: 'Account ID', value: 'account-42', protected: false },
        { key: 'API token', value: 'token-secret-123', protected: true },
      ],
    });
    const entry = changed.entries[0]!;
    expect(entry.customFields).toEqual([
      {
        key: 'Account ID',
        value: 'account-42',
        protected: false,
        hasValue: true,
      },
      {
        key: 'API token',
        value: '',
        protected: true,
        hasValue: true,
      },
    ]);
    expect(service.revealCustomField(created.sessionId, entry.id, 'API token')).toBe(
      'token-secret-123',
    );

    const edited = await service.saveEntry({
      sessionId: created.sessionId,
      entryId: entry.id,
      groupId,
      title: 'Service account',
      username: 'svc-passdeck',
      url: 'https://example.test',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
      customFields: [
        { key: 'Account ID', value: 'account-43', protected: false },
        {
          key: 'Renamed token',
          protected: true,
          preserveValue: true,
          originalKey: 'API token',
        },
      ],
    });
    expect(edited.entries[0]!.customFields[1]).toEqual({
      key: 'Renamed token',
      value: '',
      protected: true,
      hasValue: true,
    });
    expect(service.revealCustomField(created.sessionId, entry.id, 'Renamed token')).toBe(
      'token-secret-123',
    );

    await service.saveDatabase(created.sessionId);
    await service.closeDatabase(created.sessionId);

    const second = await createHarness();
    const reopened = await second.service.openDatabase({ path: filePath, password });
    expect(reopened.entries[0]!.customFields[0]!.value).toBe('account-43');
    expect(
      second.service.revealCustomField(
        reopened.sessionId,
        reopened.entries[0]!.id,
        'Renamed token',
      ),
    ).toBe('token-secret-123');
    await second.service.closeDatabase(reopened.sessionId);
  }, 30_000);

  it('adds, exports, persists and deletes entry attachments', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'Attachments.kdbx');
    const password = 'PassDeck-Attachments-2026!';
    const created = await service.createDatabase({
      path: filePath,
      password,
      name: 'Attachments',
    });
    const groupId = created.groups[0]!.id;
    const changed = await service.saveEntry({
      sessionId: created.sessionId,
      groupId,
      title: 'Entry with files',
      username: '',
      password: '',
      url: '',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
    });
    const entryId = changed.entries[0]!.id;
    const textPath = path.join(root, 'notes.txt');
    const binaryPath = path.join(root, 'sample.bin');
    await writeFile(textPath, 'attachment text', 'utf8');
    await writeFile(binaryPath, Uint8Array.from([0, 1, 2, 3, 255]));

    const withAttachments = await service.addAttachments(created.sessionId, entryId, [
      textPath,
      binaryPath,
    ]);
    expect(withAttachments.entries[0]!.attachments).toEqual([
      { name: 'notes.txt', size: 15 },
      { name: 'sample.bin', size: 5 },
    ]);

    const exportedPath = path.join(root, 'exported-notes.txt');
    await service.exportAttachment(created.sessionId, entryId, 'notes.txt', exportedPath);
    expect(await readFile(exportedPath, 'utf8')).toBe('attachment text');
    await expect(service.addAttachments(created.sessionId, entryId, [textPath])).rejects.toThrow(
      'уже существует',
    );

    await service.saveDatabase(created.sessionId);
    await service.closeDatabase(created.sessionId);

    const second = await createHarness();
    const reopened = await second.service.openDatabase({ path: filePath, password });
    expect(reopened.entries[0]!.attachments).toEqual([
      { name: 'notes.txt', size: 15 },
      { name: 'sample.bin', size: 5 },
    ]);
    const reopenedEntryId = reopened.entries[0]!.id;
    await second.service.deleteAttachment(reopened.sessionId, reopenedEntryId, 'notes.txt');
    await second.service.saveDatabase(reopened.sessionId);
    await second.service.closeDatabase(reopened.sessionId);

    const third = await createHarness();
    const finalView = await third.service.openDatabase({ path: filePath, password });
    expect(finalView.entries[0]!.attachments).toEqual([{ name: 'sample.bin', size: 5 }]);
    await third.service.closeDatabase(finalView.sessionId);
  }, 30_000);

  it('moves an entry between groups and keeps the move after reopening', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'Moves.kdbx');
    const password = 'PassDeck-Moves-2026!';
    const created = await service.createDatabase({ path: filePath, password, name: 'Moves' });
    const rootGroupId = created.groups[0]!.id;

    const withWork = await service.createGroup({
      sessionId: created.sessionId,
      parentId: rootGroupId,
      name: 'Work',
    });
    const workGroupId = withWork.groups.find((group) => group.name === 'Work')!.id;
    const withArchive = await service.createGroup({
      sessionId: created.sessionId,
      parentId: rootGroupId,
      name: 'Archive',
    });
    const archiveGroupId = withArchive.groups.find((group) => group.name === 'Archive')!.id;

    const withEntry = await service.saveEntry({
      sessionId: created.sessionId,
      groupId: workGroupId,
      title: 'Movable entry',
      username: 'demo',
      password: 'move-password',
      url: '',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
    });
    const entryId = withEntry.entries[0]!.id;

    const movedEntry = await service.moveEntry({
      sessionId: created.sessionId,
      entryId,
      targetGroupId: archiveGroupId,
    });
    expect(movedEntry.entries.find((entry) => entry.id === entryId)!.groupId).toBe(archiveGroupId);

    await service.saveDatabase(created.sessionId);
    await service.closeDatabase(created.sessionId);

    const second = await createHarness();
    const reopened = await second.service.openDatabase({ path: filePath, password });
    expect(reopened.entries.find((entry) => entry.id === entryId)!.groupId).toBe(archiveGroupId);
    await second.service.deleteEntry(reopened.sessionId, entryId);
    await second.service.saveDatabase(reopened.sessionId);
    await second.service.closeDatabase(reopened.sessionId);

    const third = await createHarness();
    const afterDelete = await third.service.openDatabase({ path: filePath, password });
    expect(afterDelete.entries).toHaveLength(0);
    expect(afterDelete.groups.some((group) => group.name === 'Recycle Bin')).toBe(false);
    await third.service.closeDatabase(afterDelete.sessionId);
  }, 30_000);

  it('manually reorders entries and keeps the order after reopening', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'EntryOrder.kdbx');
    const password = 'PassDeck-Entry-Order-2026!';
    const created = await service.createDatabase({ path: filePath, password, name: 'Entry order' });
    const groupId = created.groups[0]!.id;

    const first = (await service.saveEntry({
      sessionId: created.sessionId,
      groupId,
      title: 'First',
      username: '',
      password: '',
      url: '',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
    })).entries.find((entry) => entry.title === 'First')!;
    const second = (await service.saveEntry({
      sessionId: created.sessionId,
      groupId,
      title: 'Second',
      username: '',
      password: '',
      url: '',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
    })).entries.find((entry) => entry.title === 'Second')!;
    const third = (await service.saveEntry({
      sessionId: created.sessionId,
      groupId,
      title: 'Third',
      username: '',
      password: '',
      url: '',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
    })).entries.find((entry) => entry.title === 'Third')!;

    const reordered = await service.moveEntry({
      sessionId: created.sessionId,
      entryId: third.id,
      targetGroupId: groupId,
      beforeEntryId: first.id,
    });
    expect(reordered.entries.map((entry) => entry.title)).toEqual(['Third', 'First', 'Second']);

    await service.moveEntry({
      sessionId: created.sessionId,
      entryId: first.id,
      targetGroupId: groupId,
      beforeEntryId: null,
    });
    expect(service.getView(created.sessionId).entries.map((entry) => entry.title)).toEqual([
      'Third',
      'Second',
      'First',
    ]);

    await expect(
      service.moveEntry({
        sessionId: created.sessionId,
        entryId: second.id,
        targetGroupId: groupId,
        beforeEntryId: 'missing-entry',
      }),
    ).rejects.toThrow('Целевая позиция');

    await service.saveDatabase(created.sessionId);
    await service.closeDatabase(created.sessionId);

    const secondHarness = await createHarness();
    const reopened = await secondHarness.service.openDatabase({ path: filePath, password });
    expect(reopened.entries.map((entry) => entry.title)).toEqual(['Third', 'Second', 'First']);
    await secondHarness.service.closeDatabase(reopened.sessionId);
  }, 30_000);

  it('moves a group with all descendants and rejects invalid targets', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'GroupMoves.kdbx');
    const password = 'PassDeck-Group-Moves-2026!';
    const created = await service.createDatabase({
      path: filePath,
      password,
      name: 'Group moves',
    });
    const rootGroupId = created.groups[0]!.id;

    const withWork = await service.createGroup({
      sessionId: created.sessionId,
      parentId: rootGroupId,
      name: 'Work',
    });
    const workGroupId = withWork.groups.find((group) => group.name === 'Work')!.id;

    const withChild = await service.createGroup({
      sessionId: created.sessionId,
      parentId: workGroupId,
      name: 'Child',
    });
    const childGroupId = withChild.groups.find((group) => group.name === 'Child')!.id;

    const withArchive = await service.createGroup({
      sessionId: created.sessionId,
      parentId: rootGroupId,
      name: 'Archive',
    });
    const archiveGroupId = withArchive.groups.find((group) => group.name === 'Archive')!.id;

    const moved = await service.moveGroup({
      sessionId: created.sessionId,
      groupId: workGroupId,
      targetGroupId: archiveGroupId,
    });

    expect(moved.groups.find((group) => group.id === workGroupId)!.parentId).toBe(
      archiveGroupId,
    );
    expect(moved.groups.find((group) => group.id === childGroupId)!.parentId).toBe(
      workGroupId,
    );

    await expect(
      service.moveGroup({
        sessionId: created.sessionId,
        groupId: archiveGroupId,
        targetGroupId: childGroupId,
      }),
    ).rejects.toThrow('собственную вложенную группу');

    await expect(
      service.moveGroup({
        sessionId: created.sessionId,
        groupId: rootGroupId,
        targetGroupId: archiveGroupId,
      }),
    ).rejects.toThrow('Корневую группу');

    await service.saveDatabase(created.sessionId);
    await service.closeDatabase(created.sessionId);

    const second = await createHarness();
    const reopened = await second.service.openDatabase({ path: filePath, password });
    const reopenedWork = reopened.groups.find((group) => group.name === 'Work')!;
    const reopenedArchive = reopened.groups.find((group) => group.name === 'Archive')!;
    const reopenedChild = reopened.groups.find((group) => group.name === 'Child')!;

    expect(reopenedWork.parentId).toBe(reopenedArchive.id);
    expect(reopenedChild.parentId).toBe(reopenedWork.id);

    await second.service.closeDatabase(reopened.sessionId);
  }, 30_000);

  it('deletes a group with descendants and rejects deleting the root group', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'GroupDelete.kdbx');
    const password = 'PassDeck-Group-Delete-2026!';
    const created = await service.createDatabase({
      path: filePath,
      password,
      name: 'Group delete',
    });
    const rootGroupId = created.groups[0]!.id;
    const withWork = await service.createGroup({
      sessionId: created.sessionId,
      parentId: rootGroupId,
      name: 'Work',
    });
    const workGroupId = withWork.groups.find((group) => group.name === 'Work')!.id;
    const withChild = await service.createGroup({
      sessionId: created.sessionId,
      parentId: workGroupId,
      name: 'Child',
    });
    const childGroupId = withChild.groups.find((group) => group.name === 'Child')!.id;
    await service.saveEntry({
      sessionId: created.sessionId,
      groupId: childGroupId,
      title: 'Nested entry',
      username: '',
      password: '',
      url: '',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
    });

    await expect(service.deleteGroup(created.sessionId, rootGroupId)).rejects.toThrow('Корневую группу');
    const deleted = await service.deleteGroup(created.sessionId, workGroupId);
    expect(deleted.groups.some((group) => group.id === workGroupId)).toBe(false);
    expect(deleted.groups.some((group) => group.id === childGroupId)).toBe(false);
    expect(deleted.entries).toHaveLength(0);
    expect(deleted.groups.some((group) => group.name === 'Recycle Bin')).toBe(false);

    await service.saveDatabase(created.sessionId);
    await service.closeDatabase(created.sessionId);

    const second = await createHarness();
    const reopened = await second.service.openDatabase({ path: filePath, password });
    expect(reopened.groups.some((group) => group.name === 'Work')).toBe(false);
    expect(reopened.entries).toHaveLength(0);
    await second.service.closeDatabase(reopened.sessionId);
  }, 30_000);

  it('rejects empty, reserved and duplicate custom field names without mutating the entry', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'CustomFieldValidation.kdbx');
    const created = await service.createDatabase({
      path: filePath,
      password: 'PassDeck-Validation-2026!',
      name: 'Validation',
    });
    const groupId = created.groups[0]!.id;
    const initial = await service.saveEntry({
      sessionId: created.sessionId,
      groupId,
      title: 'Original title',
      username: '',
      password: '',
      url: '',
      notes: '',
      tags: [],
      favorite: false,
      expires: false,
    });
    const entryId = initial.entries[0]!.id;

    await expect(
      service.saveEntry({
        sessionId: created.sessionId,
        entryId,
        groupId,
        title: 'Should not be saved',
        username: '',
        url: '',
        notes: '',
        tags: [],
        favorite: false,
        expires: false,
        customFields: [{ key: 'password', value: 'bad', protected: false }],
      }),
    ).rejects.toThrow('зарезервировано');
    expect(service.getView(created.sessionId).entries[0]!.title).toBe('Original title');

    await expect(
      service.saveEntry({
        sessionId: created.sessionId,
        entryId,
        groupId,
        title: 'Original title',
        username: '',
        url: '',
        notes: '',
        tags: [],
        favorite: false,
        expires: false,
        customFields: [
          { key: 'Token', value: 'one', protected: false },
          { key: 'token', value: 'two', protected: true },
        ],
      }),
    ).rejects.toThrow('несколько раз');

    await expect(
      service.saveEntry({
        sessionId: created.sessionId,
        entryId,
        groupId,
        title: 'Original title',
        username: '',
        url: '',
        notes: '',
        tags: [],
        favorite: false,
        expires: false,
        customFields: [{ key: '   ', value: '', protected: false }],
      }),
    ).rejects.toThrow('не может быть пустым');
    await service.closeDatabase(created.sessionId);
  }, 30_000);

  it('keeps only the two most recent encrypted backups', async () => {
    const { root, backupDir, service } = await createHarness();
    const filePath = path.join(root, 'Backups.kdbx');
    const created = await service.createDatabase({
      path: filePath,
      password: 'PassDeck-Backups-2026!',
      name: 'Backups',
    });
    const groupId = created.groups[0]!.id;

    for (let index = 0; index < 4; index += 1) {
      await service.saveEntry({
        sessionId: created.sessionId,
        groupId,
        title: `Entry ${index}`,
        username: 'user',
        password: `password-${index}`,
        url: '',
        notes: '',
        tags: [],
        favorite: false,
        expires: false,
      });
      await service.saveDatabase(created.sessionId);
    }

    const [dbBackupDir] = await readdir(backupDir);
    const backups = (await readdir(path.join(backupDir, dbBackupDir!))).filter((file) => file.endsWith('.kdbx'));
    expect(backups).toHaveLength(2);
    await service.closeDatabase(created.sessionId);
  }, 30_000);

  it('queues a late edit and persists it before a requested lock', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'Concurrent.kdbx');
    const password = 'PassDeck-Concurrent-2026!';
    const created = await service.createDatabase({ path: filePath, password, name: 'Concurrent' });
    const request = {
      sessionId: created.sessionId, groupId: created.groups[0]!.id,
      title: 'First', username: 'demo', password: 'dummy', url: '', notes: '',
      tags: [], favorite: false, expires: false,
    };
    await service.saveEntry(request);

    const started = deferred();
    const release = deferred();
    const save = KdbxOperations.prototype.save;
    vi.spyOn(KdbxOperations.prototype, 'save').mockImplementationOnce(async (db) => {
      started.resolve();
      await release.promise;
      return save(db);
    });
    const saving = service.saveDatabase(created.sessionId);
    await started.promise;
    const lateEdit = service.saveEntry({ ...request, title: 'Second' });
    const locking = service.lockDatabase(created.sessionId);
    release.resolve();
    await saving;
    expect((await lateEdit).dirty).toBe(true);
    expect((await locking).locked).toBe(true);
    const reopened = await service.unlockDatabase(created.sessionId, password);
    expect(reopened.entries.map((entry) => entry.title).sort()).toEqual(['First', 'Second']);
    await service.closeDatabase(created.sessionId);
  });

  it('refuses an external replacement during save and keeps unsaved edits hidden on lock', async () => {
    const { root, service } = await createHarness();
    const filePath = path.join(root, 'ConcurrentExternal.kdbx');
    const password = 'PassDeck-External-2026!';
    const created = await service.createDatabase({ path: filePath, password, name: 'Original' });
    const change = await service.saveEntry({
      sessionId: created.sessionId, groupId: created.groups[0]!.id,
      title: 'Unsaved edit', username: 'demo', password: 'dummy', url: '', notes: '',
      tags: [], favorite: false, expires: false,
    });

    const secondPath = path.join(root, 'ExternalCopy.kdbx');
    const other = await service.createDatabase({
      path: secondPath, password: 'Unrelated-Database-2026!', name: 'External',
    });
    const replacement = await readFile(secondPath);
    const started = deferred();
    const release = deferred();
    const save = KdbxOperations.prototype.save;
    vi.spyOn(KdbxOperations.prototype, 'save').mockImplementationOnce(async (db) => {
      started.resolve();
      await release.promise;
      return save(db);
    });
    const saving = service.saveDatabase(created.sessionId);
    const refused = expect(saving).rejects.toMatchObject({ code: 'EXTERNAL_CHANGE' });
    await started.promise;
    try {
      await writeFile(filePath, replacement);
    } finally {
      release.resolve();
    }
    await refused;
    expect(await readFile(filePath)).toEqual(replacement);
    expect((await readdir(root)).some((name) => name.endsWith('.tmp'))).toBe(false);

    await expect(service.lockDatabase(created.sessionId)).rejects.toMatchObject({
      code: 'LOCKED_WITH_UNSAVED_CHANGES',
    });
    expect(service.getView(created.sessionId)).toMatchObject({ locked: true, dirty: true, entries: [] });
    expect(() => service.revealPassword(created.sessionId, change.entries[0]!.id)).toThrow('заблокирована');
    await expect(service.closeDatabase(created.sessionId)).rejects.toMatchObject({
      code: 'LOCKED_WITH_UNSAVED_CHANGES',
    });
    await expect(service.unlockDatabase(created.sessionId, 'Unrelated-Database-2026!')).rejects.toMatchObject({
      code: 'INVALID_PASSWORD',
    });
    expect((await service.unlockDatabase(created.sessionId, password)).entries[0]?.title).toBe('Unsaved edit');
    await service.closeDatabase(other.sessionId);
  });

  it('rotates two same-named databases independently', async () => {
    const { root, backupDir, service } = await createHarness();
    for (const name of ['left', 'right']) {
      const directory = path.join(root, name);
      await mkdir(directory);
      const view = await service.createDatabase({
        path: path.join(directory, 'Vault.kdbx'), password: 'PassDeck-Backups-2026!', name,
      });
      for (let i = 0; i < 3; i += 1) {
        await service.saveEntry({
          sessionId: view.sessionId, groupId: view.groups[0]!.id, title: name + i,
          username: '', url: '', notes: '', tags: [], favorite: false, expires: false,
        });
        await service.saveDatabase(view.sessionId);
      }
      await service.closeDatabase(view.sessionId);
    }
    const stored = await readdir(backupDir);
    expect(stored).toHaveLength(2);
    const databases = stored.map(async (folder) => {
      const directory = path.join(backupDir, folder);
      const files = await readdir(directory);
      expect(files).toHaveLength(2);
      const names = await Promise.all(files.map(async (file) =>
        (await new KdbxOperations().load(path.join(directory, file), 'PassDeck-Backups-2026!')).meta.name,
      ));
      expect(new Set(names).size).toBe(1);
      return names[0];
    });
    expect((await Promise.all(databases)).sort()).toEqual(['left', 'right']);
  });
});
