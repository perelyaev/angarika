import { describe, expect, it } from 'vitest';
import {
  BLOCKS_CONTRACT_VERSION,
  BlockRegistry,
  DEFAULT_BLOCK_LIMITS,
  createBlockRegistry,
  defineBlock,
  pageDocumentSchema,
  validatePageDocument,
  type BlockDefinition,
  type BlockSchema,
} from './index.js';

function emptySchema(): BlockSchema<Record<string, never>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          return { issues: [{ message: 'Ожидается объект props' }] };
        }
        const entries = Object.entries(value);
        if (entries.length > 0) return { issues: [{ message: 'Лишние props' }] };
        return { value: {} };
      },
    },
  };
}

interface HeroProps extends Record<string, unknown> {
  readonly title: string;
}

const heroSchema: BlockSchema<HeroProps> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return { issues: [{ message: 'Ожидается объект props' }] };
      }
      const raw = value as Record<string, unknown>;
      const title = raw.title;
      if (typeof title !== 'string' || title.trim() === '') {
        return { issues: [{ path: ['title'], message: 'Ожидается непустой заголовок' }] };
      }
      return { value: { title: title.trim() } };
    },
  },
};

const stackBlock = defineBlock({
  type: 'page.stack',
  title: 'Стек секций',
  schema: emptySchema(),
});

const heroBlock = defineBlock({
  type: 'section.hero',
  title: 'Hero',
  schema: heroSchema,
  fields: [{ name: 'title', label: 'Заголовок', kind: 'text', required: true }],
});

function validDocument(): Record<string, unknown> {
  return {
    contractVersion: BLOCKS_CONTRACT_VERSION,
    revision: 0,
    root: {
      id: 'landing',
      type: 'page.stack',
      props: {},
      children: [
        {
          id: 'hero',
          type: 'section.hero',
          props: { title: '  Angarika  ' },
        },
      ],
    },
  };
}

describe('BlockRegistry', () => {
  it('регистрирует типы, отдаёт список и запрещает дубли', () => {
    const registry = createBlockRegistry([stackBlock, heroBlock]);
    expect(registry.types()).toEqual(['page.stack', 'section.hero']);
    expect(registry.has('section.hero')).toBe(true);
    expect(registry.get('section.hero')).toBe(heroBlock);
    expect(registry.list()).toHaveLength(2);
    expect(() => registry.register(heroBlock)).toThrow(/уже зарегистрирован/u);
    expect(() => createBlockRegistry([heroBlock, heroBlock])).toThrow(TypeError);
  });

  it('defineBlock проверяет тип, схему, поля и defaultProps', () => {
    expect(() =>
      defineBlock({
        type: 'hero',
        title: 'Hero',
        schema: heroSchema,
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineBlock({
        type: 'section.bad',
        title: 'Bad',
        schema: {} as BlockSchema<unknown>,
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineBlock({
        type: 'section.bad',
        title: 'Bad',
        schema: heroSchema,
        fields: [
          { name: 'title', label: 'A', kind: 'text' },
          { name: 'title', label: 'B', kind: 'text' },
        ],
      }),
    ).toThrow(/повторяется/u);
    expect(() =>
      defineBlock({
        type: 'section.bad',
        title: 'Bad',
        schema: heroSchema,
        fields: [{ name: 'kind', label: 'Kind', kind: 'select', options: [] }],
      }),
    ).toThrow(/без options/u);
  });
});

describe('validatePageDocument', () => {
  it('возвращает нормализованный документ и props из схем блока', async () => {
    const registry = createBlockRegistry([stackBlock, heroBlock]);
    const result = await validatePageDocument(validDocument(), registry);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      contractVersion: 1,
      revision: 0,
      root: {
        id: 'landing',
        type: 'page.stack',
        props: {},
        children: [{ id: 'hero', type: 'section.hero', props: { title: 'Angarika' } }],
      },
    });
  });

  it('собирает ошибки с путями до props и nodeId', async () => {
    const registry = createBlockRegistry([stackBlock, heroBlock]);
    const invalid = validDocument();
    const root = invalid.root as { children: { props: { title: string } }[] };
    const hero = root.children[0];
    if (hero === undefined) throw new Error('нет hero');
    hero.props.title = '';
    const result = await validatePageDocument(invalid, registry);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([
      {
        path: ['root', 'children', 0, 'props', 'title'],
        message: 'Ожидается непустой заголовок',
        nodeId: 'hero',
      },
    ]);
  });

  it('отклоняет неизвестный тип, дубли id и неверную версию контракта', async () => {
    const registry = createBlockRegistry([stackBlock, heroBlock]);
    const document = {
      ...validDocument(),
      contractVersion: 2,
      revision: -1,
      root: {
        id: 'landing',
        type: 'page.stack',
        props: {},
        children: [
          { id: 'hero', type: 'section.unknown', props: {} },
          { id: 'hero', type: 'section.hero', props: { title: 'X' } },
        ],
      },
    };
    const result = await validatePageDocument(document, registry);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        ['contractVersion'],
        ['revision'],
        ['root', 'children', 0, 'type'],
        ['root', 'children', 1, 'id'],
      ]),
    );
    expect(result.issues.some((issue) => issue.message.includes('Неизвестный тип'))).toBe(true);
  });

  it('проверяет узлы, children, slots и JSON-совместимость props', async () => {
    const registry = createBlockRegistry([stackBlock, heroBlock]);
    const base = validDocument();
    const root = base.root as Record<string, unknown>;
    root.children = [];
    root.slots = {
      footer: [{ id: 'slot-hero', type: 'section.hero', props: { title: 'Slot' } }],
    };
    const okay = await validatePageDocument(base, registry);
    expect(okay.ok).toBe(true);
    if (okay.ok) expect(okay.value.root.slots?.footer).toHaveLength(1);

    const badRoot = base.root as Record<string, unknown>;
    badRoot.children = 'nope';
    badRoot.slots = { footer: 'nope' };
    const bad = await validatePageDocument(base, registry);
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        ['root', 'children'],
        ['root', 'slots', 'footer'],
      ]),
    );

    const jsonInvalid = validDocument();
    const invalidRoot = jsonInvalid.root as { children: { props: Record<string, unknown> }[] };
    const hero = invalidRoot.children[0];
    if (hero === undefined) throw new Error('нет hero');
    hero.props.bad = new Date();
    const jsonResult = await validatePageDocument(jsonInvalid, registry);
    expect(jsonResult.ok).toBe(false);
    if (jsonResult.ok) return;
    expect(jsonResult.issues.some((issue) => issue.message.includes('JSON'))).toBe(true);
  });

  it('применяет лимиты глубины, узлов, строки, массива и размера props', async () => {
    const registry = createBlockRegistry([stackBlock, heroBlock]);
    const deep: Record<string, unknown> = {
      contractVersion: 1,
      revision: 0,
      root: { id: 'root', type: 'page.stack', props: {} },
    };
    const current = deep.root as {
      children?: unknown[];
      id: string;
      type: string;
      props: Record<string, unknown>;
    };
    current.children = [
      {
        id: 'child',
        type: 'page.stack',
        props: {},
        children: [{ id: 'hero', type: 'section.hero', props: { title: 'Deep' } }],
      },
    ];
    const depthResult = await validatePageDocument(deep, registry, {
      limits: { maxDepth: 1 },
    });
    expect(depthResult.ok).toBe(false);
    if (!depthResult.ok) {
      expect(depthResult.issues.some((issue) => issue.message.includes('Глубина'))).toBe(true);
    }

    const nodes: Record<string, unknown>[] = [];
    for (let index = 0; index < 5; index += 1) {
      nodes.push({ id: `hero-${String(index)}`, type: 'section.hero', props: { title: 'X' } });
    }
    const nodesResult = await validatePageDocument(
      {
        contractVersion: 1,
        revision: 0,
        root: { id: 'landing', type: 'page.stack', props: {}, children: nodes },
      },
      registry,
      { limits: { maxNodes: 3 } },
    );
    expect(nodesResult.ok).toBe(false);
    if (!nodesResult.ok) {
      expect(nodesResult.issues.some((issue) => issue.message.includes('Количество блоков'))).toBe(
        true,
      );
    }

    const longString = await validatePageDocument(
      {
        contractVersion: 1,
        revision: 0,
        root: { id: 'hero', type: 'section.hero', props: { title: 'x'.repeat(20) } },
      },
      registry,
      { limits: { maxStringLength: 10 } },
    );
    expect(longString.ok).toBe(false);
    if (!longString.ok) {
      expect(longString.issues.some((issue) => issue.message.includes('Строка длиннее'))).toBe(
        true,
      );
    }

    const large = await validatePageDocument(
      {
        contractVersion: 1,
        revision: 0,
        root: { id: 'hero', type: 'section.hero', props: { title: 'x'.repeat(10) } },
      },
      registry,
      { limits: { maxPropsBytes: 5 } },
    );
    expect(large.ok).toBe(false);
    if (!large.ok) {
      expect(large.issues.some((issue) => issue.message.includes('props больше'))).toBe(true);
    }
  });

  it('поддерживает async-схемы и pageDocumentSchema как Standard Schema', async () => {
    const asyncHero: BlockDefinition<{ readonly title: string }> = {
      type: 'section.async',
      title: 'Async',
      schema: {
        '~standard': {
          version: 1,
          vendor: 'test',
          async validate(value) {
            await Promise.resolve();
            const title = (value as Record<string, unknown>).title;
            return typeof title === 'string'
              ? { value: { title: title.toUpperCase() } }
              : { issues: [{ message: 'Ожидается title' }] };
          },
        },
      },
    };
    const registry = new BlockRegistry([asyncHero]);
    const schema = pageDocumentSchema(registry);
    const result = await schema['~standard'].validate({
      contractVersion: 1,
      revision: 1,
      root: { id: 'hero', type: 'section.async', props: { title: 'hi' } },
    });
    if ('issues' in result) throw new Error('ожидался успех');
    expect(result.value.root.props).toEqual({ title: 'HI' });
    expect(DEFAULT_BLOCK_LIMITS.maxNodes).toBe(200);
  });

  it('не бросает на не-объекте и битом root', async () => {
    const registry = createBlockRegistry([stackBlock, heroBlock]);
    const notObject = await validatePageDocument('oops', registry);
    expect(notObject.ok).toBe(false);
    const badRoot = await validatePageDocument(
      { contractVersion: 1, revision: 0, root: null },
      registry,
    );
    expect(badRoot.ok).toBe(false);
    if (!badRoot.ok) expect(badRoot.issues[0]?.path).toEqual(['root']);
  });
});
