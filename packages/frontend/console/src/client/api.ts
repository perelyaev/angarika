import {
  ADMIN_API_VERSION,
  ADMIN_CSRF_HEADER,
  isAdminErrorCode,
  type AdminAuthenticatedSession,
  type AdminErrorCode,
  type AdminCommandInfo,
  type AdminIssue,
  type AdminLoginResult,
  type AdminManifest,
  type AdminResourceListQuery,
  type AdminResourcePage,
  type AdminResourceRecord,
  type AdminSessionView,
  type AdminSystemInfo,
} from '@angarika/admin';

export type AdminClientErrorCode =
  AdminErrorCode | 'network_error' | 'invalid_response' | 'cancelled';

/** Описание опасной команды, для которой консоль спрашивает подтверждение. */
export interface DangerCommand {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
}

/** Подтверждение опасного действия: true — выполнять, false — отменить. */
export type DangerGuard = (command: DangerCommand) => boolean | Promise<boolean>;

export class AdminClientError extends Error {
  readonly code: AdminClientErrorCode;
  readonly issues: readonly AdminIssue[] | undefined;
  readonly requestId: string | undefined;
  readonly status: number | undefined;

  constructor(
    code: AdminClientErrorCode,
    message: string,
    options: {
      readonly issues?: readonly AdminIssue[];
      readonly requestId?: string;
      readonly status?: number;
    } = {},
  ) {
    super(message);
    this.name = 'AdminClientError';
    this.code = code;
    this.issues = options.issues;
    this.requestId = options.requestId;
    this.status = options.status;
  }
}

export function isAdminClientError(value: unknown): value is AdminClientError {
  return value instanceof AdminClientError;
}

export function isSessionError(error: unknown): boolean {
  return (
    error instanceof AdminClientError &&
    (error.code === 'unauthenticated' || error.code === 'session_expired')
  );
}

export interface AdminClientOptions {
  /** Инъекция fetch для тестов; по умолчанию глобальный fetch. */
  readonly fetch?: typeof fetch;
  /**
   * Префикс Admin API; по умолчанию вычисляется из URL бандла: консоль,
   * отданная по `/admin/`, ходит в `/admin/api`, по `/` — в `/api`.
   */
  readonly baseUrl?: string;
}

interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'DELETE';
  readonly body?: unknown;
}

/**
 * Браузерный клиент Admin API: cookie same-origin, CSRF из сессии, разбор
 * единого конверта и типизированные данные. Не знает о React и DOM.
 */
export class AdminClient {
  readonly #fetch: typeof fetch;
  readonly #baseUrl: string;
  #csrfToken: string | undefined;
  #dangerCommands = new Map<string, DangerCommand>();
  #dangerGuard: DangerGuard | undefined;

  constructor(options: AdminClientOptions = {}) {
    this.#fetch =
      options.fetch ??
      ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        globalThis.fetch(input, init));
    this.#baseUrl = (options.baseUrl ?? defaultBaseUrl()).replace(/\/+$/u, '');
  }

  get csrfToken(): string | undefined {
    return this.#csrfToken;
  }

  async session(): Promise<AdminSessionView> {
    const session = await this.#request<AdminSessionView>('/api/session');
    this.#csrfToken = session.authenticated ? session.csrfToken : undefined;
    return session;
  }

  async login(password: string, username?: string): Promise<AdminLoginResult> {
    const credentials =
      username === undefined || username.trim() === ''
        ? { password }
        : { username: username.trim(), password };
    const result = await this.#request<AdminLoginResult>('/api/session', {
      method: 'POST',
      body: credentials,
    });
    if ('mfaRequired' in result) {
      this.#csrfToken = undefined;
      return result;
    }
    this.#csrfToken = result.csrfToken;
    return result;
  }

  /** Второй шаг входа: код из приложения или резервный код. */
  async completeMfa(challengeToken: string, code: string): Promise<AdminAuthenticatedSession> {
    const session = await this.#request<AdminAuthenticatedSession>('/api/session/mfa', {
      method: 'POST',
      body: { challengeToken, code },
    });
    this.#csrfToken = session.csrfToken;
    return session;
  }

  async logout(): Promise<AdminSessionView> {
    const session = await this.#request<AdminSessionView>('/api/session', {
      method: 'DELETE',
    });
    this.#csrfToken = undefined;
    return session;
  }

  manifest(): Promise<AdminManifest> {
    return this.#request<AdminManifest>('/api/manifest').then((manifest) => {
      this.setCommands(manifest.commands);
      return manifest;
    });
  }

  /** Запоминает опасные команды манифеста: перед их вызовом нужен guard. */
  setCommands(commands: readonly AdminCommandInfo[]): void {
    this.#dangerCommands = new Map(
      commands
        .filter((command) => command.danger && command.mutates)
        .map((command) => [
          command.id,
          {
            id: command.id,
            title: command.title,
            ...(command.description === undefined ? {} : { description: command.description }),
          },
        ]),
    );
  }

  /** UI-подтверждение опасных команд; без guard они выполняются как раньше. */
  setDangerGuard(guard: DangerGuard | undefined): void {
    this.#dangerGuard = guard;
  }

  system(): Promise<AdminSystemInfo> {
    return this.#request<AdminSystemInfo>('/api/system');
  }

  async runCommand<Output = unknown>(id: string, input: unknown = {}): Promise<Output> {
    const danger = this.#dangerCommands.get(id);
    if (danger !== undefined && this.#dangerGuard !== undefined) {
      const approved = await this.#dangerGuard(danger);
      if (!approved) {
        throw new AdminClientError('cancelled', 'Действие отменено');
      }
    }
    return this.#request<Output>(`/api/commands/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: input,
    });
  }

  listResource<Item = AdminResourceRecord>(
    resourceId: string,
    query: AdminResourceListQuery = {},
  ): Promise<AdminResourcePage<Item>> {
    return this.#request<AdminResourcePage<Item>>(
      `/api/resources/${encodeURIComponent(resourceId)}/list`,
      { method: 'POST', body: query },
    );
  }

  async #request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const headers = new Headers({ accept: 'application/json' });
    if (options.body !== undefined) headers.set('content-type', 'application/json');
    if (this.#csrfToken !== undefined) headers.set(ADMIN_CSRF_HEADER, this.#csrfToken);

    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        credentials: 'same-origin',
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch {
      throw new AdminClientError('network_error', 'Не удалось подключиться к Admin API');
    }

    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      throw new AdminClientError('invalid_response', 'Admin API вернул не JSON', {
        status: response.status,
      });
    }

    if (!isRecord(raw) || typeof raw.ok !== 'boolean') {
      throw new AdminClientError('invalid_response', 'Неожиданный формат ответа Admin API', {
        status: response.status,
      });
    }

    if (!raw.ok) {
      const error = isRecord(raw.error) ? raw.error : {};
      const codeText = error.code;
      const code: AdminErrorCode =
        typeof codeText === 'string' && isAdminErrorCode(codeText) ? codeText : 'internal_error';
      const message = typeof error.message === 'string' ? error.message : 'Ошибка Admin API';
      const requestId = typeof error.requestId === 'string' ? error.requestId : undefined;
      const issues = parseIssues(error.issues);
      throw new AdminClientError(code, message, {
        ...(issues === undefined ? {} : { issues }),
        ...(requestId === undefined ? {} : { requestId }),
        status: response.status,
      });
    }

    if (raw.apiVersion !== ADMIN_API_VERSION) {
      throw new AdminClientError(
        'invalid_response',
        `Несовместимая версия Admin API: ожидалась ${String(ADMIN_API_VERSION)}`,
        { status: response.status },
      );
    }
    if (!('data' in raw)) {
      throw new AdminClientError('invalid_response', 'В ответе Admin API нет data', {
        status: response.status,
      });
    }
    return raw.data as T;
  }
}

export function createAdminClient(options: AdminClientOptions = {}): AdminClient {
  return new AdminClient(options);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * База API относительно расположения бандла: `/admin/app.js` → `/admin`,
 * `/app.js` → `/`. В Node и тестах `import.meta.url` файловый — пусто
 * (запросы идут на текущий origin).
 */
function defaultBaseUrl(): string {
  try {
    const url = new URL(import.meta.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const directory = url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1);
    return directory.replace(/\/+$/u, '');
  } catch {
    return '';
  }
}

function parseIssues(value: unknown): readonly AdminIssue[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const issues: AdminIssue[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.message !== 'string') continue;
    const pathRaw = item.path;
    const path: (string | number)[] = [];
    if (Array.isArray(pathRaw)) {
      for (const segment of pathRaw) {
        if (typeof segment === 'string' || typeof segment === 'number') path.push(segment);
      }
    }
    issues.push({ path, message: item.message });
  }
  return issues;
}
