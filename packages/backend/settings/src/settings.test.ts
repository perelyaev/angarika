import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SettingsConflictError,
  SettingsValidationError,
  createMemorySettingsStore,
  createSettings,
  createSqliteSettingsStore,
  defineSettings,
  type SettingsSchema,
} from './index.js';

interface StringRule {
  readonly nonEmpty?: boolean;
  readonly maxLength?: number;
  readonly transform?: (value: string) => string;
}

function stringSchema(rule: StringRule = {}): SettingsSchema<string> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        if (typeof value !== 'string') {
          return { issues: [{ message: 'Ожидается строка' }] };
        }
        if (rule.nonEmpty === true && value.trim() === '') {
          return { issues: [{ message: 'Строка не может быть пустой' }] };
        }
        if (rule.maxLength !== undefined && value.length > rule.maxLength) {
          return { issues: [{ message: `Максимум ${String(rule.maxLength)} символов` }] };
        }
        return { value: rule.transform?.(value) ?? value };
      },
    },
  };
}

function booleanSchema(): SettingsSchema<boolean> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        return typeof value === 'boolean'
          ? { value }
          : { issues: [{ message: 'Ожидается boolean' }] };
      },
    },
  };
}

function numberSchema(): SettingsSchema<number> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        return typeof value === 'number' && Number.isFinite(value)
          ? { value }
          : { issues: [{ message: 'Ожидается число' }] };
      },
    },
  };
}

const siteDefinition = defineSettings({
  siteTitle: {
    schema: stringSchema({ nonEmpty: true, maxLength: 80 }),
    default: 'Angarika',
    label: 'Название сайта',
    description: 'Отображается в шапке и title',
  },
  announcement: {
    schema: stringSchema({ maxLength: 200 }),
    default: '',
    label: 'Объявление',
    kind: 'textarea',
    required: false,
  },
  maintenance: {
    schema: booleanSchema(),
    default: false,
    label: 'Режим обслуживания',
  },
  pageSize: {
    schema: numberSchema(),
    default: 20,
    label: 'Размер страницы',
  },
});

const cleanup: (() => void)[] = [];

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

describe('defineSettings', () => {
  it('отклоняет небезопасные ключи, не-схемы и несовместимые подсказки', () => {
    expect(() =>
      defineSettings({
        __proto__: {
          schema: stringSchema(),
          default: 'x',
        },
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineSettings({
        siteTitle: { schema: {} as SettingsSchema<string>, default: 'x' },
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineSettings({
        count: { schema: numberSchema(), default: 'one', kind: 'number' },
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineSettings({
        data: { schema: stringSchema(), default: undefined as unknown as string },
      }),
    ).toThrow(TypeError);
  });

  it('описывает поля для админки без раскрытия схем', () => {
    const settings = createSettings({
      definition: siteDefinition,
      store: createMemorySettingsStore(),
    });
    expect(settings.describe()).toEqual([
      {
        key: 'siteTitle',
        label: 'Название сайта',
        description: 'Отображается в шапке и title',
        kind: 'text',
        required: true,
        defaultValue: 'Angarika',
      },
      {
        key: 'announcement',
        label: 'Объявление',
        kind: 'textarea',
        required: false,
        defaultValue: '',
      },
      {
        key: 'maintenance',
        label: 'Режим обслуживания',
        kind: 'boolean',
        required: true,
        defaultValue: false,
      },
      {
        key: 'pageSize',
        label: 'Размер страницы',
        kind: 'number',
        required: true,
        defaultValue: 20,
      },
    ]);
  });
});

describe('createSettings', () => {
  it('читает значения по умолчанию как версию 0 и не пишет их в хранилище', async () => {
    const store = createMemorySettingsStore();
    const settings = createSettings({ definition: siteDefinition, store });

    const snapshot = await settings.read();
    expect(snapshot).toEqual({
      values: { siteTitle: 'Angarika', announcement: '', maintenance: false, pageSize: 20 },
      version: 0,
      updatedAt: null,
    });
    expect(await settings.get('pageSize')).toBe(20);
    await expect(store.read('default')).resolves.toEqual({
      values: {},
      version: 0,
      updatedAt: null,
    });
  });

  it('валидирует, сохраняет только переопределения и возвращает изменённые ключи', async () => {
    const store = createMemorySettingsStore();
    const settings = createSettings({ definition: siteDefinition, store });

    const result = await settings.update(
      { siteTitle: ' Angarika Docs ', announcement: 'Новое объявление' },
      { expectedVersion: 0, at: '2026-12-23T10:00:00.000Z' },
    );
    expect(result).toEqual({
      values: {
        siteTitle: ' Angarika Docs ',
        announcement: 'Новое объявление',
        maintenance: false,
        pageSize: 20,
      },
      version: 1,
      updatedAt: '2026-12-23T10:00:00.000Z',
      changedKeys: ['siteTitle', 'announcement'],
    });
    await expect(store.read('default')).resolves.toEqual({
      values: { siteTitle: ' Angarika Docs ', announcement: 'Новое объявление' },
      version: 1,
      updatedAt: '2026-12-23T10:00:00.000Z',
    });
    await expect(settings.read()).resolves.toEqual({
      values: {
        siteTitle: ' Angarika Docs ',
        announcement: 'Новое объявление',
        maintenance: false,
        pageSize: 20,
      },
      version: 1,
      updatedAt: '2026-12-23T10:00:00.000Z',
    });
  });

  it('возвращает ошибки по полям и ничего не записывает при невалидном входе', async () => {
    const store = createMemorySettingsStore();
    const settings = createSettings({ definition: siteDefinition, store });

    const badPatch = {
      siteTitle: 'x'.repeat(81),
      announcement: 42 as unknown as string,
      unknown: 'nope',
    } as unknown as Parameters<typeof settings.update>[0];
    const failed = settings.update(badPatch, { expectedVersion: 0 });
    await expect(failed).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(failed).rejects.toMatchObject({
      issues: [
        { path: ['siteTitle'], message: 'Максимум 80 символов' },
        { path: ['announcement'], message: 'Ожидается строка' },
        { path: ['unknown'], message: 'Неизвестная настройка' },
      ],
    });
    await expect(store.read('default')).resolves.toMatchObject({ version: 0, values: {} });
  });

  it('сообщает о конфликте версий и не перетирает более новое значение', async () => {
    const store = createMemorySettingsStore();
    const settings = createSettings({ definition: siteDefinition, store });
    await settings.update({ siteTitle: 'Первая вкладка' }, { expectedVersion: 0 });

    const stale = settings.update({ siteTitle: 'Вторая вкладка' }, { expectedVersion: 0 });
    await expect(stale).rejects.toBeInstanceOf(SettingsConflictError);
    await expect(stale).rejects.toMatchObject({ expectedVersion: 0, currentVersion: 1 });
    expect((await settings.read()).values.siteTitle).toBe('Первая вкладка');
  });

  it('сохраняет результат преобразования схемы и считает изменённые ключи по значению', async () => {
    const canonical = defineSettings({
      slug: {
        schema: stringSchema({ transform: (value) => value.trim().toLowerCase() }),
        default: 'home',
      },
    });
    const settings = createSettings({
      definition: canonical,
      store: createMemorySettingsStore(),
    });

    const result = await settings.update({ slug: '  LANDING ' }, { expectedVersion: 0 });
    expect(result.values.slug).toBe('landing');
    expect(result.changedKeys).toEqual(['slug']);

    const noop = await settings.update({ slug: 'landing' }, { expectedVersion: 1 });
    expect(noop.changedKeys).toEqual([]);
    expect(noop.version).toBe(2);
  });

  it('поддерживает async-схемы и изолирует namespace', async () => {
    const asyncSchema: SettingsSchema<string> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        async validate(value) {
          await Promise.resolve();
          return typeof value === 'string'
            ? { value: `#${value}` }
            : { issues: [{ message: 'Ожидается строка' }] };
        },
      },
    };
    const definition = defineSettings({ tag: { schema: asyncSchema, default: 'a' } });
    const store = createMemorySettingsStore();
    const first = createSettings({ definition, store, namespace: 'first' });
    const second = createSettings({ definition, store, namespace: 'second' });

    expect((await first.read()).values.tag).toBe('#a');
    await first.update({ tag: 'x' }, { expectedVersion: 0 });
    expect((await first.read()).values.tag).toBe('#x');
    expect((await second.read()).values.tag).toBe('#a');
    expect((await store.read('second')).version).toBe(0);
  });

  it('не отдаёт клиенту исходные значения в ошибке сохранённых данных', async () => {
    const store = createMemorySettingsStore();
    await store.compareAndSet('default', {
      expectedVersion: 0,
      values: { siteTitle: 42 },
      updatedAt: '2026-12-23T10:00:00.000Z',
    });
    const settings = createSettings({ definition: siteDefinition, store });
    const reading = settings.read();
    await expect(reading).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(reading).rejects.toMatchObject({
      issues: [{ path: ['siteTitle'], message: 'Ожидается строка' }],
    });
    try {
      await reading;
    } catch (error) {
      expect(String(error)).not.toContain('42');
    }
  });
});

describe('SqliteSettingsStore', () => {
  it('переживает перезапуск, сохраняя версию и значения', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'angarika-settings-'));
    cleanup.push(() => {
      rmSync(directory, { recursive: true, force: true });
    });
    const path = join(directory, 'settings.sqlite');

    const firstStore = createSqliteSettingsStore({ path });
    const first = createSettings({ definition: siteDefinition, store: firstStore });
    await first.update(
      { siteTitle: 'Сохранённый заголовок', maintenance: true },
      { expectedVersion: 0, at: '2026-12-23T11:00:00.000Z' },
    );
    firstStore.close();

    const secondStore = createSqliteSettingsStore({ path });
    cleanup.push(() => {
      secondStore.close();
    });
    const second = createSettings({ definition: siteDefinition, store: secondStore });
    await expect(second.read()).resolves.toEqual({
      values: {
        siteTitle: 'Сохранённый заголовок',
        announcement: '',
        maintenance: true,
        pageSize: 20,
      },
      version: 1,
      updatedAt: '2026-12-23T11:00:00.000Z',
    });
  });

  it('сериализует конкурентных писателей через CAS и отдаёт конфликт проигравшему', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'angarika-settings-'));
    cleanup.push(() => {
      rmSync(directory, { recursive: true, force: true });
    });
    const path = join(directory, 'settings.sqlite');
    const storeA = createSqliteSettingsStore({ path });
    const storeB = createSqliteSettingsStore({ path });
    cleanup.push(
      () => {
        storeA.close();
      },
      () => {
        storeB.close();
      },
    );
    const first = createSettings({ definition: siteDefinition, store: storeA });
    const second = createSettings({ definition: siteDefinition, store: storeB });

    const winner = await first.update({ siteTitle: 'A' }, { expectedVersion: 0 });
    expect(winner.version).toBe(1);
    const loser = second.update({ siteTitle: 'B' }, { expectedVersion: 0 });
    await expect(loser).rejects.toBeInstanceOf(SettingsConflictError);
    expect((await first.read()).values.siteTitle).toBe('A');
  });
});
