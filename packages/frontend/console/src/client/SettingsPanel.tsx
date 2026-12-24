import { useCallback, useEffect, useState, type SubmitEvent, type JSX } from 'react';
import type { AdminIssue, AdminSettingsPanelDescriptor, AdminSettingField } from '@angarika/admin';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Spinner,
  Textarea,
} from '@angarika/ui';
import { AdminClientError, isSessionError, type AdminClient } from './api.js';
import { errorMessage, formatDateTime } from './format.js';

export interface SettingsPanelProps {
  readonly client: AdminClient;
  readonly panel: AdminSettingsPanelDescriptor;
  readonly onSessionExpired: () => void;
  /** Роль без права записи: только просмотр. */
  readonly readOnly?: boolean;
}

type FormState = Record<string, string | boolean>;

interface SettingsReadData {
  readonly values: Record<string, unknown>;
  readonly version: number;
  readonly updatedAt: string | null;
}

interface SettingsUpdateData extends SettingsReadData {
  readonly updatedAt: string;
  readonly changedKeys: readonly string[];
}

type PanelState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly version: number;
      readonly updatedAt: string | null;
      readonly values: Record<string, unknown>;
      readonly form: FormState;
      readonly savedForm: FormState;
    };

interface Notice {
  readonly variant: 'success' | 'error';
  readonly title: string;
  readonly message: string;
  readonly offerReload?: boolean;
}

export function SettingsPanel({
  client,
  panel,
  onSessionExpired,
  readOnly = false,
}: SettingsPanelProps): JSX.Element {
  const [state, setState] = useState<PanelState>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const working = busy || readOnly;

  const load = useCallback(async (): Promise<void> => {
    setState({ kind: 'loading' });
    setFieldErrors({});
    setNotice(null);
    try {
      const data = await client.runCommand<SettingsReadData>(panel.readCommand, {});
      const form = formFromValues(panel.fields, data.values);
      setState({
        kind: 'ready',
        version: data.version,
        updatedAt: data.updatedAt,
        values: data.values,
        form,
        savedForm: form,
      });
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      setState({ kind: 'error', message: errorMessage(error) });
    }
  }, [client, onSessionExpired, panel.fields, panel.readCommand]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === 'loading') {
    return (
      <Card>
        <CardContent className="console-inline">
          <Spinner label="Загрузка настроек" />
          <span>Чтение значений…</span>
        </CardContent>
      </Card>
    );
  }

  if (state.kind === 'error') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Не удалось загрузить настройки</CardTitle>
          <CardDescription>Команда чтения не вернула данные.</CardDescription>
        </CardHeader>
        <CardContent className="console-stack">
          <Alert variant="error">
            <AlertTitle>Ошибка чтения</AlertTitle>
            <AlertDescription>{state.message}</AlertDescription>
          </Alert>
          <Button variant="outline" onClick={() => void load()}>
            Повторить
          </Button>
        </CardContent>
      </Card>
    );
  }

  const dirty = JSON.stringify(state.form) !== JSON.stringify(state.savedForm);

  function updateField(key: string, value: string | boolean): void {
    setState((previous) =>
      previous.kind === 'ready'
        ? { ...previous, form: { ...previous.form, [key]: value } }
        : previous,
    );
    setFieldErrors((previous) => {
      if (!(key in previous)) return previous;
      const next: Record<string, string> = {};
      for (const [errorKey, message] of Object.entries(previous)) {
        if (errorKey !== key) next[errorKey] = message;
      }
      return next;
    });
    setNotice(null);
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (state.kind !== 'ready' || working) return;
    const parsed = parseForm(panel.fields, state.form);
    if (!parsed.ok) {
      setFieldErrors(parsed.errors);
      setNotice({
        variant: 'error',
        title: 'Проверьте поля',
        message: 'Исправьте подсвеченные значения и попробуйте снова.',
      });
      return;
    }

    setBusy(true);
    setFieldErrors({});
    setNotice(null);
    try {
      const data = await client.runCommand<SettingsUpdateData>(panel.command, {
        expectedVersion: state.version,
        values: parsed.values,
      });
      const form = formFromValues(panel.fields, data.values);
      setState({
        kind: 'ready',
        version: data.version,
        updatedAt: data.updatedAt,
        values: data.values,
        form,
        savedForm: form,
      });
      setNotice({
        variant: 'success',
        title: 'Сохранено',
        message:
          data.changedKeys.length === 0
            ? 'Значения не изменились.'
            : `Изменения сохранены: ${data.changedKeys.join(', ')}.`,
      });
    } catch (error) {
      if (isSessionError(error)) {
        onSessionExpired();
        return;
      }
      if (error instanceof AdminClientError) {
        const errors = issuesByField(error.issues ?? []);
        setFieldErrors(errors);
        setNotice({
          variant: 'error',
          title: error.code === 'conflict' ? 'Конфликт версий' : 'Не удалось сохранить',
          message: error.message,
          offerReload: error.code === 'conflict',
        });
      } else {
        setNotice({
          variant: 'error',
          title: 'Не удалось сохранить',
          message: errorMessage(error),
        });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="console-stack">
      {readOnly && (
        <Alert variant="info">
          <AlertTitle>Только чтение</AlertTitle>
          <AlertDescription>
            Ваша роль не позволяет менять настройки; значения показаны для просмотра.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{panel.title}</CardTitle>
          <CardDescription>
            {panel.description ?? 'Значения применяются без пересборки и деплоя.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="console-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <p className="console-meta">
              Версия: {String(state.version)} · Обновлено: {formatDateTime(state.updatedAt)}
            </p>

            {notice !== null && (
              <Alert variant={notice.variant}>
                <AlertTitle>{notice.title}</AlertTitle>
                <AlertDescription>{notice.message}</AlertDescription>
                {notice.offerReload === true && (
                  <div className="console-alert-actions">
                    <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
                      Загрузить актуальные значения
                    </Button>
                  </div>
                )}
              </Alert>
            )}

            {panel.fields.map((field) => (
              <SettingField
                key={field.key}
                panelId={panel.id}
                field={field}
                value={state.form[field.key] ?? ''}
                error={fieldErrors[field.key]}
                disabled={working}
                onChange={(value) => {
                  updateField(field.key, value);
                }}
              />
            ))}

            <div className="console-actions">
              <Button type="submit" disabled={working || !dirty}>
                {busy ? 'Сохранение…' : 'Сохранить'}
              </Button>
              {dirty && !busy && <span className="console-meta">Есть несохранённые изменения</span>}
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

interface SettingFieldProps {
  readonly panelId: string;
  readonly field: AdminSettingField;
  readonly value: string | boolean;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: string | boolean) => void;
}

function SettingField({
  panelId,
  field,
  value,
  error,
  disabled,
  onChange,
}: SettingFieldProps): JSX.Element {
  const id = `console-setting-${panelId}-${field.key}`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy =
    [field.description === undefined ? '' : helpId, error === undefined ? '' : errorId]
      .filter((part) => part !== '')
      .join(' ') || undefined;

  if (field.kind === 'boolean') {
    return (
      <div className="console-field">
        <label className="console-checkbox" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            disabled={disabled}
            aria-describedby={describedBy}
            onChange={(event) => {
              onChange(event.target.checked);
            }}
          />
          <span>{field.label}</span>
        </label>
        {field.description !== undefined && (
          <p className="console-help" id={helpId}>
            {field.description}
          </p>
        )}
        {error !== undefined && (
          <p className="console-error" id={errorId}>
            {error}
          </p>
        )}
      </div>
    );
  }

  const common = {
    id,
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': describedBy,
    disabled,
  } as const;

  return (
    <div className="console-field">
      <Label htmlFor={id}>{field.label}</Label>
      {field.kind === 'textarea' || field.kind === 'json' ? (
        <Textarea
          {...common}
          value={typeof value === 'string' ? value : ''}
          rows={field.kind === 'json' ? 6 : 3}
          spellCheck={field.kind === 'json' ? false : undefined}
          className={field.kind === 'json' ? 'console-json' : undefined}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      ) : (
        <Input
          {...common}
          type={field.kind === 'number' ? 'number' : 'text'}
          step={field.kind === 'number' ? 'any' : undefined}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
      {field.description !== undefined && (
        <p className="console-help" id={helpId}>
          {field.description}
        </p>
      )}
      {field.kind === 'json' && field.description === undefined && (
        <p className="console-help" id={helpId}>
          Значение в формате JSON.
        </p>
      )}
      {error !== undefined && (
        <p className="console-error" id={errorId}>
          {error}
        </p>
      )}
    </div>
  );
}

function formFromValues(
  fields: readonly AdminSettingField[],
  values: Readonly<Record<string, unknown>>,
): FormState {
  const form: FormState = {};
  for (const field of fields) {
    const value = values[field.key];
    if (field.kind === 'boolean') {
      form[field.key] = value === true;
    } else if (field.kind === 'json') {
      form[field.key] = value === undefined ? '' : JSON.stringify(value, null, 2);
    } else if (value === undefined || value === null) {
      form[field.key] = '';
    } else {
      form[field.key] =
        typeof value === 'string'
          ? value
          : typeof value === 'number' || typeof value === 'boolean'
            ? String(value)
            : JSON.stringify(value);
    }
  }
  return form;
}

function parseForm(
  fields: readonly AdminSettingField[],
  form: Readonly<FormState>,
):
  | { readonly ok: true; readonly values: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly errors: Record<string, string>;
    } {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const raw = form[field.key];
    if (field.kind === 'boolean') {
      values[field.key] = raw === true;
      continue;
    }
    const text = typeof raw === 'string' ? raw : '';
    if (field.kind === 'number') {
      const trimmed = text.trim();
      if (trimmed === '') {
        values[field.key] = text;
      } else {
        const number = Number(trimmed);
        values[field.key] = Number.isFinite(number) ? number : text;
      }
    } else if (field.kind === 'json') {
      if (text.trim() === '') {
        values[field.key] = null;
      } else {
        try {
          values[field.key] = JSON.parse(text) as unknown;
        } catch {
          errors[field.key] = 'Некорректный JSON';
        }
      }
    } else {
      values[field.key] = text;
    }
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, values };
}

function issuesByField(issues: readonly AdminIssue[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const [scope, key] = issue.path;
    if (scope !== 'values' || typeof key !== 'string' || key in errors) continue;
    errors[key] = issue.message;
  }
  return errors;
}
