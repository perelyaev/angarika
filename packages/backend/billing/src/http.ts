import { HttpError, type Context, type Handler } from '@angarika/core';
import {
  BillingError,
  type Billing,
  type BillingInboxEvent,
  type BillingOutboxDeadEffect,
  type CreateInvoiceInput,
  type CreateInvoiceItemInput,
  type Invoice,
} from './billing.js';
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
      // Сюда попадают сетевой/провайдерский сбой и сбой txn₂ после
      // createPayment: pending-attempt уже durable, повторять нужно с тем же
      // attemptId, а не генерировать новый.
      return ctx.json(
        {
          ok: false,
          error: 'payment_provider_unavailable',
          code: 'payment_provider_unavailable',
          requestId: ctx.requestId,
          retryWithSameAttemptId: true,
        },
        { status: 502 },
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
    const events: readonly BillingInboxEvent[] = await billing.listInbox({
      ...(status === null ? {} : { status: status as BillingInboxStatus }),
      ...(checked.limit === undefined ? {} : { limit: checked.limit }),
    });
    return ctx.json(events);
  });
}

/** GET /billing/admin/outbox/dead: dead-эффекты с причиной, только admin. */
export function listDeadRoute(billing: Billing, options: BillingAdminRouteOptions): Handler {
  const checked = requireAdmin(options);
  return billingHttp(async (ctx) => {
    await adminAllowed(checked, ctx);
    const effects: readonly BillingOutboxDeadEffect[] = await billing.listDead({
      ...(checked.limit === undefined ? {} : { limit: checked.limit }),
    });
    return ctx.json(effects);
  });
}
