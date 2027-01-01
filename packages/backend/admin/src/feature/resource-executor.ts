import type { Context } from '@angarika/core';
import { AdminCommandError, type AdminIssue, type AdminResourceDefinition } from '../index.js';
import { toAdminIssues, type CommandExecutorDeps } from './command-executor.js';
import { MESSAGES } from './messages.js';

/** Порты ресурсного исполнителя: реестр ресурсов плюс общие порты команд. */
export interface ResourceExecutorDeps extends CommandExecutorDeps {
  resourceFor(id: string): AdminResourceDefinition | undefined;
}

/**
 * Выполнение `POST /api/resources/:id/list`: origin/session, read-capability,
 * валидация query и вызов доменного `list.run`.
 */
export class AdminResourceExecutor {
  readonly #deps: ResourceExecutorDeps;

  constructor(deps: ResourceExecutorDeps) {
    this.#deps = deps;
  }

  async execute(ctx: Context): Promise<Response> {
    const deps = this.#deps;
    if (!(await deps.isAllowedOrigin(ctx))) {
      return deps.error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const lookup = await deps.lookupSession(ctx);
    if (lookup.kind !== 'valid') return deps.unauthorized(ctx, lookup);

    const resourceId = ctx.params.id ?? '';
    const resource = deps.resourceFor(resourceId);
    if (resource === undefined) {
      return deps.error(ctx, 'not_found', `Неизвестный ресурс ${resourceId}`);
    }
    const actor = await deps.actorFor(lookup.actorId);
    if (!(await deps.can(actor, resource.readCapability))) {
      return deps.error(ctx, 'forbidden', MESSAGES.forbidden);
    }
    const now = deps.now();

    let raw: unknown;
    try {
      raw = await ctx.parseBody();
    } catch {
      return deps.error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }

    let query: unknown;
    try {
      const result = await resource.list.input['~standard'].validate(raw);
      if ('issues' in result) {
        return await deps.error(ctx, 'validation_error', MESSAGES.validation_error, {
          issues: toAdminIssues(result.issues),
        });
      }
      query = result.value;
    } catch (error) {
      await deps.reportError(error, ctx.requestId);
      return deps.error(ctx, 'internal_error', MESSAGES.internal_error);
    }

    try {
      const page = await resource.list.run(query, {
        actor,
        requestId: ctx.requestId,
        now,
      });
      return await deps.success(ctx, page);
    } catch (error) {
      if (error instanceof AdminCommandError) {
        const options: { readonly issues?: readonly AdminIssue[] } =
          error.issues === undefined ? {} : { issues: error.issues };
        return await deps.error(ctx, error.code, error.message, options);
      }
      await deps.reportError(error, ctx.requestId);
      return await deps.error(ctx, 'internal_error', MESSAGES.internal_error);
    }
  }
}
