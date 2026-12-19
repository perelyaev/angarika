import {
  HttpError,
  defineFeature,
  type Context,
  type FeatureDefinition,
  type FeatureHealth,
  type FeatureHealthStatus,
  type FeatureRoute,
  type Handler,
} from '@angarika/core';
import type { QueueConsumer, QueuePort } from '@angarika/queue';
import type { PaymentEvent } from '@angarika/payments';
import {
  BillingError,
  type Billing,
  type BillingOutboxHandler,
  type CreateInvoiceInput,
  type CreateInvoiceItemInput,
  type Invoice,
} from './billing.js';
import { billingSchemaMigration } from './migrations.js';
import type { BillingInboxStatus } from './types.js';

export type BillingCustomerIdResolver = (
  ctx: Context,
) => string | null | undefined | Promise<string | null | undefined>;

export type BillingInvoiceAccess = (ctx: Context, invoice: Invoice) => boolean | Promise<boolean>;

export interface BillingCustomerOptions {
  /** Обязательный host-колбэк: кто плательщик в этом запросе. */
  readonly customerId: BillingCustomerIdResolver;
}

export interface BillingInvoiceRouteOptions extends BillingCustomerOptions {
  /** Обязательный host-колбэк: можно ли этому запросу видеть счёт. */
  readonly canAccessInvoice: BillingInvoiceAccess;
}

export interface BillingAdminRouteOptions {
  /** Обязательный host-колбэк; false → 403. Отсутствие — TypeError при монтировании. */
  readonly admin: (ctx: Context) => boolean | Promise<boolean>;
  /** Маленький лимит по умолчанию; admin-роуты отдают сырые события. */
  readonly limit?: number;
}

function requireCustomerResolver(options: BillingCustomerOptions): BillingCustomerIdResolver {
  if (typeof options.customerId !== 'function') {
    throw new TypeError('billing HTTP: customerId callback обязателен');
  }
  return options.customerId;
}

function requireInvoiceOptions(options: BillingInvoiceRouteOptions): BillingInvoiceRouteOptions {
  if (typeof options.canAccessInvoice !== 'function') {
    throw new TypeError('billing HTTP: canAccessInvoice callback обязателен');
  }
  requireCustomerResolver(options);
  return options;
}

function requireAdmin(options: BillingAdminRouteOptions): BillingAdminRouteOptions {
  if (typeof options.admin !== 'function') {
    throw new TypeError('billing HTTP: admin callback обязателен');
  }
  const limit = options.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new TypeError('billing HTTP: limit должен быть положительным целым');
  }
  return { admin: options.admin, limit };
}

async function customerOf(resolver: BillingCustomerIdResolver, ctx: Context): Promise<string> {
  const customerId = await resolver(ctx);
  if (typeof customerId !== 'string' || customerId.trim() === '') {
    throw new HttpError(401, 'unauthorized', { code: 'unauthorized' });
  }
  return customerId;
}

function asRecord(value: unknown, field = 'body'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BillingError('invalid', `billing HTTP: ${field} должен быть объектом`);
  }
  return value as Record<string, unknown>;
}

function requiredStringField(raw: Record<string, unknown>, field: string): string {
  const value = raw[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BillingError('invalid', `billing.${field}: непустая строка обязательна`);
  }
  return value;
}

function parseItems(value: unknown): readonly CreateInvoiceItemInput[] {
  if (!Array.isArray(value)) {
    throw new BillingError('invalid', 'billing.items: массив обязателен');
  }
  return value.map((entry, index) => {
    const item = asRecord(entry, `items[${String(index)}]`);
    if (typeof item.description !== 'string') {
      throw new BillingError(
        'invalid',
        `billing.items[${String(index)}].description: строка обязательна`,
      );
    }
    return {
      ...(typeof item.id === 'string' ? { id: item.id } : {}),
      description: item.description,
      quantity: item.quantity as number,
      unitAmountMinor: item.unitAmountMinor as number,
    };
  });
}

function parseCreateInvoiceBody(body: unknown, customerId: string): CreateInvoiceInput {
  const raw = asRecord(body);
  return {
    id: requiredStringField(raw, 'id'),
    customerId,
    currency: requiredStringField(raw, 'currency'),
    items: parseItems(raw.items),
  };
}

function parseStartPaymentBody(body: unknown): {
  readonly attemptId: string;
  readonly returnUrl: string;
  readonly amountMinor?: number;
  readonly description?: string;
} {
  const raw = asRecord(body);
  const amountMinor = raw.amountMinor;
  if (amountMinor !== undefined && typeof amountMinor !== 'number') {
    throw new BillingError('invalid', 'billing.amountMinor: число обязательно');
  }
  const description = raw.description;
  if (description !== undefined && typeof description !== 'string') {
    throw new BillingError('invalid', 'billing.description: строка обязательна');
  }
  return {
    attemptId: requiredStringField(raw, 'attemptId'),
    returnUrl: requiredStringField(raw, 'returnUrl'),
    ...(amountMinor === undefined ? {} : { amountMinor }),
    ...(description === undefined ? {} : { description }),
  };
}

function invoiceMatchesRequest(existing: Invoice, request: CreateInvoiceInput): boolean {
  if (
    existing.id !== request.id ||
    existing.customerId !== request.customerId ||
    existing.currency !== request.currency ||
    existing.items.length !== request.items.length
  ) {
    return false;
  }
  return request.items.every((item, index) => {
    const saved = existing.items[index];
    return (
      saved !== undefined &&
      (item.id === undefined || saved.id === item.id) &&
      saved.description === item.description &&
      saved.quantity === item.quantity &&
      saved.unitAmountMinor === item.unitAmountMinor
    );
  });
}

function toHttpError(error: BillingError): HttpError {
  switch (error.code) {
    case 'invalid':
      return new HttpError(400, error.message, { code: 'validation_error' });
    case 'not_found':
      return new HttpError(404, error.message, { code: 'not_found' });
    case 'conflict':
      return new HttpError(409, error.message, { code: 'conflict' });
  }
}

function billingHttp(handler: Handler): Handler {
  return async (ctx) => {
    try {
      return await handler(ctx);
    } catch (error) {
      if (error instanceof BillingError) throw toHttpError(error);
      throw error;
    }
  };
}

function isProviderFailure(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (error instanceof Error) {
    return (
      error.name === 'YooKassaHttpError' ||
      error.name === 'AbortError' ||
      error.name === 'TimeoutError' ||
      error.message.startsWith('ЮKassa ')
    );
  }
  return false;
}

/** POST /billing/invoices: host резолвит customerId, invoiceId — ключ идемпотентности. */
export function createInvoiceRoute(billing: Billing, options: BillingCustomerOptions): Handler {
  const resolver = requireCustomerResolver(options);
  return billingHttp(async (ctx) => {
    const customerId = await customerOf(resolver, ctx);
    const input = parseCreateInvoiceBody(ctx.body, customerId);
    try {
      const invoice = await billing.createInvoice(input);
      return ctx.json(invoice, { status: 201 });
    } catch (error) {
      if (error instanceof BillingError && error.code === 'conflict') {
        const existing = await billing.getInvoice(input.id ?? '');
        if (existing !== undefined && invoiceMatchesRequest(existing, input)) {
          return ctx.json(existing, { status: 200 });
        }
      }
      throw error;
    }
  });
}

/** GET /billing/invoices/:id. */
export function getInvoiceRoute(billing: Billing, options: BillingInvoiceRouteOptions): Handler {
  const checked = requireInvoiceOptions(options);
  const resolver = requireCustomerResolver(checked);
  return billingHttp(async (ctx) => {
    await customerOf(resolver, ctx);
    const id = ctx.params.id;
    if (typeof id !== 'string' || id === '') {
      throw new BillingError('invalid', 'billing HTTP: invoice id обязателен');
    }
    const invoice = await billing.getInvoice(id);
    if (invoice === undefined || !(await checked.canAccessInvoice(ctx, invoice))) {
      throw new BillingError('not_found', 'billing: invoice не найден');
    }
    return ctx.json(invoice);
  });
}

/** POST /billing/invoices/:id/payments; повтор с тем же attemptId идемпотентен. */
export function startPaymentRoute(billing: Billing, options: BillingInvoiceRouteOptions): Handler {
  const checked = requireInvoiceOptions(options);
  const resolver = requireCustomerResolver(checked);
  return billingHttp(async (ctx) => {
    await customerOf(resolver, ctx);
    const id = ctx.params.id;
    if (typeof id !== 'string' || id === '') {
      throw new BillingError('invalid', 'billing HTTP: invoice id обязателен');
    }
    const invoice = await billing.getInvoice(id);
    if (invoice === undefined || !(await checked.canAccessInvoice(ctx, invoice))) {
      throw new BillingError('not_found', 'billing: invoice не найден');
    }
    const body = parseStartPaymentBody(ctx.body);
    try {
      const attempt = await billing.startPayment({ invoiceId: id, ...body });
      return ctx.json(attempt);
    } catch (error) {
      if (error instanceof BillingError) throw error;
      const providerFailure = isProviderFailure(error);
      // Сетевой/провайдерский сбой и сбой txn₂ после createPayment:
      // pending-attempt уже durable, повторять нужно с тем же attemptId.
      // Остальные (storage/internal) ошибки — 500, но с тем же безопасным
      // советом: attemptId уже мог быть создан в txn₁.
      return ctx.json(
        {
          ok: false,
          error: providerFailure ? 'payment_provider_unavailable' : 'billing_internal_error',
          code: providerFailure ? 'payment_provider_unavailable' : 'billing_internal_error',
          requestId: ctx.requestId,
          retryWithSameAttemptId: true,
        },
        { status: providerFailure ? 502 : 500 },
      );
    }
  });
}

async function adminAllowed(options: BillingAdminRouteOptions, ctx: Context): Promise<void> {
  const allowed = await options.admin(ctx);
  if (!allowed) throw new HttpError(403, 'forbidden', { code: 'forbidden' });
}

/** GET /billing/admin/inbox[?status=...]: сырые события, только admin. */
export function listInboxRoute(billing: Billing, options: BillingAdminRouteOptions): Handler {
  const checked = requireAdmin(options);
  return billingHttp(async (ctx) => {
    await adminAllowed(checked, ctx);
    const status = ctx.query.get('status');
    const cursor = ctx.query.get('cursor');
    const page = await billing.listInboxPage({
      ...(status === null ? {} : { status: status as BillingInboxStatus }),
      ...(checked.limit === undefined ? {} : { limit: checked.limit }),
      ...(cursor === null ? {} : { cursor }),
    });
    if (page.nextCursor !== undefined) ctx.setResponseHeader('x-next-cursor', page.nextCursor);
    return ctx.json(page.items);
  });
}

/** GET /billing/admin/outbox/dead: dead-эффекты с причиной, только admin. */
export function listDeadRoute(billing: Billing, options: BillingAdminRouteOptions): Handler {
  const checked = requireAdmin(options);
  return billingHttp(async (ctx) => {
    await adminAllowed(checked, ctx);
    const cursor = ctx.query.get('cursor');
    const page = await billing.listDeadPage({
      ...(checked.limit === undefined ? {} : { limit: checked.limit }),
      ...(cursor === null ? {} : { cursor }),
    });
    if (page.nextCursor !== undefined) ctx.setResponseHeader('x-next-cursor', page.nextCursor);
    return ctx.json(page.items);
  });
}

export interface BillingFeatureDeps {
  /** Автономный доменный сервис; его store/соединение принадлежат хосту. */
  readonly billing: Billing;
  /** Очередь платежных событий; фича только открывает/закрывает свой consumer. */
  readonly queue: QueuePort;
  readonly customerId: BillingCustomerIdResolver;
  readonly canAccessInvoice: BillingInvoiceAccess;
  /** Если задан, монтируются read-only admin-маршруты. */
  readonly admin?: BillingAdminRouteOptions['admin'];
  readonly adminLimit?: number;
  readonly onOutboxEffect?: BillingOutboxHandler;
  /** Интервал pollOutbox в мс; 0 отключает фоновый poll. По умолчанию 1000. */
  readonly pollIntervalMs?: number;
}

/**
 * Feature-привязка биллинга к Angarika.
 *
 * Домен, store, provider и queue получены извне и не закрываются фичей.
 * start() открывает только свой consumer и запускает собственный poll;
 * stop() останавливает их и дожидается in-flight, не закрывая адаптеры.
 */
export function createBillingFeature(): FeatureDefinition<BillingFeatureDeps> {
  return defineFeature({
    name: 'billing',
    create(deps) {
      const pollIntervalMs = deps.pollIntervalMs ?? 1000;
      if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 0) {
        throw new TypeError('billing feature: pollIntervalMs должен быть неотрицательным целым');
      }

      const routes: FeatureRoute[] = [
        {
          method: 'POST',
          path: '/billing/invoices',
          handler: createInvoiceRoute(deps.billing, { customerId: deps.customerId }),
          description: 'Create billing invoice (idempotent by invoiceId)',
        },
        {
          method: 'GET',
          path: '/billing/invoices/:id',
          handler: getInvoiceRoute(deps.billing, {
            customerId: deps.customerId,
            canAccessInvoice: deps.canAccessInvoice,
          }),
        },
        {
          method: 'POST',
          path: '/billing/invoices/:id/payments',
          handler: startPaymentRoute(deps.billing, {
            customerId: deps.customerId,
            canAccessInvoice: deps.canAccessInvoice,
          }),
        },
      ];
      if (deps.admin !== undefined) {
        const adminOptions: BillingAdminRouteOptions = {
          admin: deps.admin,
          ...(deps.adminLimit === undefined ? {} : { limit: deps.adminLimit }),
        };
        routes.push(
          {
            method: 'GET',
            path: '/billing/admin/inbox',
            handler: listInboxRoute(deps.billing, adminOptions),
          },
          {
            method: 'GET',
            path: '/billing/admin/outbox/dead',
            handler: listDeadRoute(deps.billing, adminOptions),
          },
        );
      }

      let consumer: QueueConsumer | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      let activePoll: Promise<void> | undefined;
      let started = false;
      let lastPollError: string | undefined;

      const pollOnce = (): void => {
        if (activePoll !== undefined) return;
        const handler: BillingOutboxHandler = deps.onOutboxEffect ?? (() => undefined);
        const current = deps.billing
          .pollOutbox({ handler })
          .then(() => {
            lastPollError = undefined;
          })
          .catch((error: unknown) => {
            lastPollError = error instanceof Error ? error.message : String(error);
          })
          .finally(() => {
            if (activePoll === current) activePoll = undefined;
          });
        activePoll = current;
      };

      return {
        routes,
        migrations: [billingSchemaMigration],
        async start() {
          if (started) return;
          const opened = await deps.queue.openConsumer(async (task) => {
            if (task.name === 'payment.event') {
              await deps.billing.apply(task.payload as PaymentEvent);
            }
          });
          consumer = opened;
          started = true;
          if (pollIntervalMs > 0) {
            timer = setInterval(pollOnce, pollIntervalMs);
            timer.unref();
          }
        },
        async stop() {
          if (!started) return;
          started = false;
          if (timer !== undefined) {
            clearInterval(timer);
            timer = undefined;
          }
          const pending: Promise<unknown>[] = [];
          if (activePoll !== undefined) pending.push(activePoll);
          if (consumer !== undefined) pending.push(consumer.stop());
          consumer = undefined;
          const results = await Promise.allSettled(pending);
          const failed = results.find((result) => result.status === 'rejected');
          if (failed?.status === 'rejected') throw failed.reason;
        },
        async health(): Promise<FeatureHealth> {
          const checks: Record<string, FeatureHealthStatus> = {};
          let status: FeatureHealthStatus = 'ok';
          let dead = 0;
          let storeOk = true;
          try {
            dead = (await deps.billing.listDead({ limit: 100 })).length;
          } catch {
            storeOk = false;
          }
          checks.lifecycle = started ? 'ok' : 'unavailable';
          checks.store = storeOk ? 'ok' : 'unavailable';
          checks.consumer = started && consumer !== undefined ? 'ok' : 'unavailable';
          checks.poll = lastPollError === undefined ? 'ok' : 'degraded';
          checks.deadOutbox = dead === 0 ? 'ok' : 'degraded';

          if (!started || !storeOk) status = 'unavailable';
          else if (lastPollError !== undefined || dead > 0) status = 'degraded';
          return { status, checks, details: { deadOutbox: dead } };
        },
      };
    },
  });
}
