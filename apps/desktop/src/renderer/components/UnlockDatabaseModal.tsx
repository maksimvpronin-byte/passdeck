import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from './Modal';

type UnlockDatabaseModalProps = {
  databaseName: string;
  databasePath: string | undefined;
  password: string;
  onPasswordChange: (password: string) => void;
  onSubmit: (event: FormEvent, enrollTouchId: boolean) => Promise<void>;
  onTouchId: () => Promise<void>;
  onCancel: () => void;
};

export function UnlockDatabaseModal({
  databaseName,
  databasePath,
  password,
  onPasswordChange,
  onSubmit,
  onTouchId,
  onCancel,
}: UnlockDatabaseModalProps) {
  const [touchId, setTouchId] = useState<{available: boolean; enabled: boolean} | null>(null);
  const [enroll, setEnroll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    if (!databasePath) return;
    let current = true;
    void window.passdeck.touchId.status(databasePath).then((result) => {
      if (current && result.ok && result.data) setTouchId(result.data);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [databasePath]);

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      await action();
    } catch {
      setFailure('Не удалось выполнить запрос. Попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Разблокировка базы" onClose={busy ? () => undefined : onCancel}>
      <form className="form" onSubmit={(event) => {
        event.preventDefault();
        void run(() => onSubmit(event, touchId?.available === true && !touchId.enabled && enroll));
      }}>
        <div className="file-chip">{databaseName}</div>
        <label>
          <span>Мастер-пароль</span>
          <input
            type="password"
            value={password}
            onChange={(event) => onPasswordChange(event.target.value)}
            autoFocus
            autoComplete="current-password"
            placeholder="Введите мастер-пароль"
            disabled={busy}
          />
        </label>
        {touchId?.available && !touchId.enabled ? (
          <label>
            <span>Включить Touch ID для этой базы</span>
            <input type="checkbox" checked={enroll} disabled={busy} onChange={(event) => setEnroll(event.target.checked)} />
            <span>Мастер-пароль сохранится в зашифрованном виде только после подтверждения Touch ID.</span>
          </label>
        ) : null}
        {failure ? <p role="alert">{failure}</p> : null}
        <div className="form__actions">
          {touchId?.enabled && databasePath ? (
            <>
              <button className="button button--ghost" type="button" disabled={busy} onClick={() => {
                void run(async () => {
                  const result = await window.passdeck.touchId.forget(databasePath);
                  if (result.ok) setTouchId({ available: true, enabled: false });
                  else setFailure(result.error?.message ?? 'Не удалось отключить Touch ID.');
                });
              }}>
                Отключить Touch ID
              </button>
              <button className="button button--ghost" type="button" disabled={busy} onClick={() => void run(onTouchId)}>
                Открыть через Touch ID
              </button>
            </>
          ) : null}
          <button className="button button--ghost" type="button" disabled={busy} onClick={onCancel}>
            Отмена
          </button>
          <button className="button button--primary" type="submit" disabled={busy || !password}>
            Открыть
          </button>
        </div>
      </form>
    </Modal>
  );
}
