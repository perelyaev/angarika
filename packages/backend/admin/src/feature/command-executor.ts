import { createHash } from 'node:crypto';
import type { Context } from '@angarika/core';
import type { AdminIdempotencyPort, AdminJsonValue, AdminOutboxPort } from './ports.js';
import {
  AdminCommandError,
  type AdminActor,
  type AdminAuditDetails,
  type AdminCommandDefinition,
  type AdminErrorCode,
  type AdminIssue,
  type AdminSchemaIssue,
} from '../index.js';
import type { SessionLookup } from './session-lookup.js';
import { MESSAGES } from './messages.js';
import type { MaybePromise } from './maybe-promise.js';

type ResponseHeader = readonly [string, string];

export interface CommandExecutorErrorOptions {
  readonly issues?: readonly AdminIssue[];
  readonly headers?: readonly ResponseHeader[];
}

/** Порты Admin, нужные исполнителю команд; HTTP и сессии остаются снаружи. */
export interface CommandExecutorDeps {
  readonly outbox?: AdminOutboxPort | undefined;
  readonly idempotency?: AdminIdempotencyPort | undefined;
  readonly idempotencyTtlMs?: number;
  now(): Date;
  isAllowedOrigin(ctx: Context): MaybePromise<boolean>;
  lookupSession(ctx: Context): MaybePromise<SessionLookup>;
  unauthorized(
    ctx: Context,
    lookup: Exclude<SessionLookup, { readonly kind: 'valid' }>,
  ): MaybePromise<Response>;
  actorFor(actorId: string): MaybePromise<AdminActor>;
  can(actor: AdminActor, capability: string | undefined): MaybePromise<boolean>;
  csrfMatches(ctx: Context, expected: string): MaybePromise<boolean>;
  reportError(error: unknown, requestId: string): MaybePromise<void>;
  audit(
    now: Date,
    actorId: string,
    commandId: string,
    requestId: string,
    result: 'ok' | 'error',
    errorCode?: AdminErrorCode,
    details?: AdminAuditDetails,
  ): MaybePromise<void>;
  internalError(
    ctx: Context,
    error: unknown,
    now: Date,
    actorId: string,
    command: AdminCommandDefinition<unknown>,
    audited: boolean,
  ): MaybePromise<Response>;
  success(ctx: Context, data: unknown): MaybePromise<Response>;
  error(
    ctx: Context,
    code: AdminErrorCode,
    message: string,
    options?: CommandExecutorErrorOptions,
  ): MaybePromise<Response>;
}

/**
 * Выполнение зарегистрированной команды: capability, CSRF, разбор body,
 * валидация схемы, аудит и маппинг ошибок. Не знает, откуда взялась команда.
 */
export class AdminCommandExecutor {
  readonly #deps: CommandExecutorDeps;

  constructor(deps: CommandExecutorDeps) {
    this.#deps = deps;
  }

  async execute(ctx: Context, command: AdminCommandDefinition<unknown>): Promise<Response> {
    const deps = this.#deps;
    if (!(await deps.isAllowedOrigin(ctx))) {
      return deps.error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const lookup = await deps.lookupSession(ctx);
    if (lookup.kind !== 'valid') return deps.unauthorized(ctx, lookup);

    const mutates = command.mutates !== false;
    const audited = mutates || command.auditRead === true;
    const actor = await deps.actorFor(lookup.actorId);
    const now = deps.now();

    if (!(await deps.can(actor, command.capability))) {
      if (audited) {
        await deps.audit(now, actor.id, command.id, ctx.requestId, 'error', 'forbidden');
      }
      return deps.error(ctx, 'forbidden', MESSAGES.forbidden);
    }
    if (mutates && !(await deps.csrfMatches(ctx, lookup.csrfToken))) {
      await deps.audit(now, actor.id, command.id, ctx.requestId, 'error', 'csrf_failed');
      return deps.error(ctx, 'csrf_failed', MESSAGES.csrf_failed);
    }

    let raw: unknown;
    try {
      raw = await ctx.parseBody();
    } catch {
      if (audited) {
        await deps.audit(now, actor.id, command.id, ctx.requestId, 'error', 'invalid_input');
      }
      return deps.error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }

    let input: unknown;
    if (command.input !== undefined) {
      let result;
      try {
        result = await command.input['~standard'].validate(raw);
      } catch (error) {
        return await deps.internalError(ctx, error, now, actor.id, command, audited);
      }
      if ('issues' in result) {
        const issues = toAdminIssues(result.issues);
        if (audited) {
          await deps.audit(now, actor.id, command.id, ctx.requestId, 'error', 'validation_error');
        }
        return deps.error(ctx, 'validation_error', MESSAGES.validation_error, { issues });
      }
      input = result.value;
    }

    const idempotencyKey = ctx.header('idempotency-key');
    const idempotency =
      deps.idempotency === undefined || idempotencyKey === null || idempotencyKey.trim() === ''
        ? undefined
        : {
            scope: `admin.command:${command.id}`,
            key: idempotencyKey.slice(0, 200),
            requestHash: createHash('sha256')
              .update(JSON.stringify(raw ?? null))
              .digest('hex'),
          };
    if (idempotency !== undefined && deps.idempotency !== undefined) {
      const begun = await deps.idempotency.begin({
        ...idempotency,
        now: now.getTime(),
        expiresAt: now.getTime() + (deps.idempotencyTtlMs ?? 24 * 60 * 60 * 1000),
      });
      if (begun.kind === 'replay') return deps.success(ctx, begun.response);
      if (begun.kind === 'conflict') {
        return deps.error(ctx, 'conflict', 'Idempotency-Key уже использован с другим запросом');
      }
      if (begun.kind === 'in_progress') {
        return deps.error(ctx, 'conflict', 'Команда с этим Idempotency-Key ещё выполняется');
      }
    }

    try {
      const output = await command.run(input, {
        actor,
        requestId: ctx.requestId,
        now,
        sessionId: lookup.sessionId,
      });
      if (audited) {
        let details: AdminAuditDetails | undefined;
        if (command.auditDetails !== undefined) {
          try {
            details = command.auditDetails(output);
          } catch (error) {
            await deps.reportError(error, ctx.requestId);
          }
        }
        try {
          await deps.audit(now, actor.id, command.id, ctx.requestId, 'ok', undefined, details);
        } catch (error) {
          await deps.reportError(error, ctx.requestId);
          return await deps.error(ctx, 'internal_error', MESSAGES.internal_error);
        }
      }
      if (idempotency !== undefined && deps.idempotency !== undefined) {
        await deps.idempotency.complete({
          ...idempotency,
          response: toAdminJsonValue(output),
        });
      }
      await enqueueOutbox(deps.outbox, command.id, actor.id, ctx.requestId, output);
      return await deps.success(ctx, output);
    } catch (error) {
      if (error instanceof AdminCommandError) {
        if (audited) {
          await deps.audit(now, actor.id, command.id, ctx.requestId, 'error', error.code);
        }
        const options: { readonly issues?: readonly AdminIssue[] } =
          error.issues === undefined ? {} : { issues: error.issues };
        if (idempotency !== undefined && deps.idempotency !== undefined) {
          await deps.idempotency.fail(idempotency.scope, idempotency.key);
        }
        return deps.error(ctx, error.code, error.message, options);
      }
      if (idempotency !== undefined && deps.idempotency !== undefined) {
        await deps.idempotency.fail(idempotency.scope, idempotency.key);
      }
      return await deps.internalError(ctx, error, now, actor.id, command, audited);
    }
  }
}

export function toAdminIssues(issues: readonly AdminSchemaIssue[]): AdminIssue[] {
  return issues.map((issue) => ({
    path: (issue.path ?? []).flatMap((segment) => {
      if (typeof segment === 'string' || typeof segment === 'number') return [segment];
      if (typeof segment === 'object') {
        const key = segment.key;
        if (typeof key === 'string' || typeof key === 'number') return [key];
      }
      return [];
    }),
    message: issue.message,
  }));
}

function toAdminJsonValue(value: unknown): AdminJsonValue {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as AdminJsonValue;
  } catch {
    return null;
  }
}

/** Outbox — best-effort после успешной команды; сбой не ломает ответ. */
async function enqueueOutbox(
  outbox: AdminOutboxPort | undefined,
  commandId: string,
  actorId: string,
  requestId: string,
  output: unknown,
): Promise<void> {
  if (outbox === undefined) return;
  try {
    await outbox.enqueue({
      topic: 'admin.command',
      payload: {
        commandId,
        actorId,
        requestId,
        output: toAdminJsonValue(output),
      },
    });
  } catch {
    // Команда уже выполнена и аудирована: outbox не должен менять ответ.
  }
}
