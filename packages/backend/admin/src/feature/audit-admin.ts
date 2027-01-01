import {
  defineAdminCommand,
  defineAdminResource,
  type AdminAuditEvent,
  type AdminIssue,
  type AdminResourceDefinition,
  type AdminSchema,
} from '../index.js';
import type { Admin } from './admin.js';

export interface AuditAdminOptions {
  readonly panelId?: string;
  readonly title?: string;
  readonly description?: string;
  readonly order?: number;
}

interface AuditListQuery {
  readonly limit: number;
  readonly before?: number;
  readonly result?: 'ok' | 'error';
  readonly commandId?: string;
  readonly actorUsername?: string;
}

interface AuditExportQuery {
  readonly since?: string;
  readonly until?: string;
  readonly commandId?: string;
  readonly result?: 'ok' | 'error';
  readonly actorUsername?: string;
  readonly limit: number;
}

interface AuditPruneQuery {
  readonly olderThanDays?: number;
  readonly maxRows?: number;
}

function normalizeIsoDate(value: unknown, path: string, issues: AdminIssue[]): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') {
    issues.push({ path: [path], message: 'Ожидается ISO-дата' });
    return undefined;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    issues.push({ path: [path], message: 'Ожидается ISO-дата' });
    return undefined;
  }
  return new Date(parsed).toISOString();
}

const AUDIT_EXPORT_INPUT_SCHEMA: AdminSchema<AuditExportQuery> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const issues: AdminIssue[] = [];
      const since = normalizeIsoDate(raw.since, 'since', issues);
      const until = normalizeIsoDate(raw.until, 'until', issues);
      if (since !== undefined && until !== undefined && since > until) {
        issues.push({ path: ['until'], message: 'Конец периода раньше начала' });
      }
      let limit = 1000;
      const limitRaw = raw.limit;
      if (limitRaw !== undefined) {
        if (
          typeof limitRaw === 'number' &&
          Number.isInteger(limitRaw) &&
          limitRaw >= 1 &&
          limitRaw <= 5000
        ) {
          limit = limitRaw;
        } else {
          issues.push({ path: ['limit'], message: 'Целое число от 1 до 5000' });
        }
      }
      let commandId: string | undefined;
      const commandRaw = raw.commandId;
      if (commandRaw !== undefined && commandRaw !== '') {
        if (typeof commandRaw === 'string' && commandRaw.trim().length <= 120) {
          commandId = commandRaw.trim();
        } else {
          issues.push({ path: ['commandId'], message: 'Строка до 120 символов' });
        }
      }
      let result: 'ok' | 'error' | undefined;
      const resultRaw = raw.result;
      if (resultRaw !== undefined && resultRaw !== '') {
        if (resultRaw === 'ok' || resultRaw === 'error') result = resultRaw;
        else issues.push({ path: ['result'], message: 'Значение: ok или error' });
      }
      let actorUsername: string | undefined;
      const actorRaw = raw.actorUsername;
      if (actorRaw !== undefined && actorRaw !== '') {
        if (typeof actorRaw === 'string' && actorRaw.trim().length <= 64) {
          const trimmed = actorRaw.trim();
          if (trimmed !== '') actorUsername = trimmed;
        } else {
          issues.push({ path: ['actorUsername'], message: 'Строка до 64 символов' });
        }
      }
      if (issues.length > 0) return { issues };
      return {
        value: {
          limit,
          ...(since === undefined ? {} : { since }),
          ...(until === undefined ? {} : { until }),
          ...(commandId === undefined ? {} : { commandId }),
          ...(result === undefined ? {} : { result }),
          ...(actorUsername === undefined ? {} : { actorUsername }),
        },
      };
    },
  },
};

const AUDIT_PRUNE_INPUT_SCHEMA: AdminSchema<AuditPruneQuery> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const issues: AdminIssue[] = [];
      const olderThanDays = raw.olderThanDays;
      const maxRows = raw.maxRows;
      if (
        olderThanDays !== undefined &&
        (typeof olderThanDays !== 'number' ||
          !Number.isInteger(olderThanDays) ||
          olderThanDays < 1 ||
          olderThanDays > 3650)
      ) {
        issues.push({ path: ['olderThanDays'], message: 'Целое число от 1 до 3650' });
      }
      if (
        maxRows !== undefined &&
        (typeof maxRows !== 'number' || !Number.isInteger(maxRows) || maxRows < 1)
      ) {
        issues.push({ path: ['maxRows'], message: 'Положительное целое' });
      }
      if (olderThanDays === undefined && maxRows === undefined) {
        issues.push({ path: [], message: 'Укажите olderThanDays или maxRows' });
      }
      if (issues.length > 0) return { issues };
      return {
        value: {
          ...(typeof olderThanDays === 'number' ? { olderThanDays } : {}),
          ...(typeof maxRows === 'number' ? { maxRows } : {}),
        },
      };
    },
  },
};

const AUDIT_LIST_INPUT_SCHEMA: AdminSchema<AuditListQuery> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      const issues: AdminIssue[] = [];
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса списка' }] };
      }

      let limit = 50;
      const limitRaw = raw.limit;
      if (limitRaw !== undefined) {
        if (
          typeof limitRaw === 'number' &&
          Number.isInteger(limitRaw) &&
          limitRaw >= 1 &&
          limitRaw <= 100
        ) {
          limit = limitRaw;
        } else {
          issues.push({ path: ['limit'], message: 'Целое число от 1 до 100' });
        }
      }

      let before: number | undefined;
      const cursorRaw = raw.cursor;
      if (cursorRaw !== undefined && cursorRaw !== '') {
        if (
          typeof cursorRaw === 'string' &&
          /^[1-9]\d*$/u.test(cursorRaw) &&
          Number.isSafeInteger(Number(cursorRaw))
        ) {
          before = Number(cursorRaw);
        } else {
          issues.push({ path: ['cursor'], message: 'Некорректный курсор' });
        }
      }

      let result: 'ok' | 'error' | undefined;
      let commandId: string | undefined;
      let actorUsername: string | undefined;
      const filtersRaw = raw.filters;
      if (filtersRaw !== undefined) {
        if (!isPlainRecord(filtersRaw)) {
          issues.push({ path: ['filters'], message: 'Ожидается объект фильтров' });
        } else {
          const resultRaw = filtersRaw.result;
          if (resultRaw !== undefined && resultRaw !== '') {
            if (resultRaw === 'ok' || resultRaw === 'error') result = resultRaw;
            else issues.push({ path: ['filters', 'result'], message: 'Значение: ok или error' });
          }
          const commandRaw = filtersRaw.commandId;
          if (commandRaw !== undefined && commandRaw !== '') {
            if (typeof commandRaw === 'string' && commandRaw.trim().length <= 120) {
              const trimmed = commandRaw.trim();
              if (trimmed !== '') commandId = trimmed;
            } else {
              issues.push({ path: ['filters', 'commandId'], message: 'Строка до 120 символов' });
            }
          }
          const actorRaw = filtersRaw.actorUsername;
          if (actorRaw !== undefined && actorRaw !== '') {
            if (typeof actorRaw === 'string' && actorRaw.trim().length <= 64) {
              const trimmed = actorRaw.trim();
              if (trimmed !== '') actorUsername = trimmed;
            } else {
              issues.push({
                path: ['filters', 'actorUsername'],
                message: 'Строка до 64 символов',
              });
            }
          }
        }
      }

      if (issues.length > 0) return { issues };
      return {
        value: {
          limit,
          ...(before === undefined ? {} : { before }),
          ...(result === undefined ? {} : { result }),
          ...(commandId === undefined ? {} : { commandId }),
          ...(actorUsername === undefined ? {} : { actorUsername }),
        },
      };
    },
  },
};

/** Регистрирует встроенный read-only ресурс журнала аудита. */
export function registerAuditAdmin(admin: Admin, options: AuditAdminOptions = {}): void {
  admin.registerCommand(
    defineAdminCommand<AuditExportQuery, { readonly items: readonly AdminAuditEvent[] }>({
      id: 'audit.export',
      title: 'Выгрузить журнал аудита',
      description: 'Записи по фильтрам, по возрастанию id; до 5000 за один раз',
      capability: 'audit.read',
      mutates: false,
      auditRead: true,
      input: AUDIT_EXPORT_INPUT_SCHEMA,
      run: async (query) => ({
        items: await admin.exportAudit({
          limit: query.limit,
          ...(query.since === undefined ? {} : { since: query.since }),
          ...(query.until === undefined ? {} : { until: query.until }),
          ...(query.commandId === undefined ? {} : { commandId: query.commandId }),
          ...(query.result === undefined ? {} : { result: query.result }),
          ...(query.actorUsername === undefined ? {} : { actorUsername: query.actorUsername }),
        }),
      }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<AuditPruneQuery, { readonly removed: number }>({
      id: 'audit.prune',
      title: 'Очистить старые записи аудита',
      description: 'Удаляет записи старше N дней и/или оставляет N последних',
      capability: 'audit.write',
      mutates: true,
      danger: true,
      input: AUDIT_PRUNE_INPUT_SCHEMA,
      run: async (query) => ({
        removed: await admin.pruneAudit({
          ...(query.olderThanDays === undefined ? {} : { olderThanDays: query.olderThanDays }),
          ...(query.maxRows === undefined ? {} : { maxRows: query.maxRows }),
        }),
      }),
      auditDetails: (output) => ({ removed: output.removed }),
    }),
  );

  const resource: AdminResourceDefinition<AuditListQuery, AdminAuditEvent> = defineAdminResource<
    AuditListQuery,
    AdminAuditEvent
  >({
    id: 'audit',
    title: 'Журнал действий',
    description: 'Операции Admin API: актор, команда, результат и requestId.',
    readCapability: 'audit.read',
    fields: [
      { name: 'at', label: 'Время', type: 'datetime' },
      { name: 'actorId', label: 'Актор', type: 'code' },
      { name: 'actorUsername', label: 'Пользователь', type: 'code' },
      { name: 'commandId', label: 'Команда', type: 'code' },
      {
        name: 'result',
        label: 'Результат',
        type: 'badge',
        valueLabels: { ok: 'успех', error: 'ошибка' },
        tones: { ok: 'success', error: 'danger' },
      },
      { name: 'errorCode', label: 'Ошибка', type: 'code' },
      { name: 'requestId', label: 'Request ID', type: 'code' },
      { name: 'details', label: 'Детали', type: 'json' },
    ],
    filters: [
      {
        name: 'result',
        label: 'Результат',
        type: 'select',
        options: [
          { value: 'ok', label: 'успех' },
          { value: 'error', label: 'ошибка' },
        ],
      },
      { name: 'commandId', label: 'Команда', type: 'text' },
      { name: 'actorUsername', label: 'Пользователь', type: 'text' },
    ],
    list: {
      input: AUDIT_LIST_INPUT_SCHEMA,
      async run(query) {
        const page = await admin.listAudit({
          limit: query.limit,
          ...(query.before === undefined ? {} : { before: query.before }),
          ...(query.result === undefined ? {} : { result: query.result }),
          ...(query.commandId === undefined ? {} : { commandId: query.commandId }),
          ...(query.actorUsername === undefined ? {} : { actorUsername: query.actorUsername }),
        });
        return {
          items: page.items,
          ...(page.nextCursor === undefined ? {} : { nextCursor: String(page.nextCursor) }),
        };
      },
    },
  });

  admin.registerResource(resource, {
    ...(options.panelId === undefined ? {} : { id: options.panelId }),
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(options.description === undefined ? {} : { description: options.description }),
    order: options.order ?? 500,
    exportCommand: 'audit.export',
    pruneCommand: 'audit.prune',
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}
