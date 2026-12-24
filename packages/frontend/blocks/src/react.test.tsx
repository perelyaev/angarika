import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { defineBlock, type BlockSchema, type PageDocument } from './index.js';
import { createReactBlockKit } from './react.js';

const stringSchema: BlockSchema<{ readonly title: string }> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      const title = (value as Record<string, unknown>).title;
      return typeof title === 'string'
        ? { value: { title } }
        : { issues: [{ path: ['title'], message: 'Ожидается строка' }] };
    },
  },
};

const stackSchema: BlockSchema<Record<string, never>> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      return typeof value === 'object' && value !== null
        ? { value: {} }
        : { issues: [{ message: 'Ожидается объект' }] };
    },
  },
};

const stackBlock = defineBlock({
  type: 'page.stack',
  title: 'Стек',
  schema: stackSchema,
});
const heroBlock = defineBlock<{ readonly title: string }>({
  type: 'section.hero',
  title: 'Hero',
  schema: stringSchema,
});

function Stack({ children }: { readonly children?: ReactNode }): ReactNode {
  return <section data-stack="">{children}</section>;
}

function Hero({ title }: { readonly title: string }): ReactNode {
  return <h1 data-hero="">{title}</h1>;
}

const document: PageDocument = {
  contractVersion: 1,
  revision: 0,
  root: {
    id: 'landing',
    type: 'page.stack',
    props: {},
    children: [{ id: 'hero', type: 'section.hero', props: { title: 'Angarika' } }],
  },
};

describe('createReactBlockKit', () => {
  it('резолвит type в компонент, передаёт props и рендерит children', () => {
    const kit = createReactBlockKit();
    kit.register(stackBlock, Stack).register(heroBlock, Hero);
    expect(kit.types()).toEqual(['page.stack', 'section.hero']);
    expect(kit.renderToStaticMarkup(document)).toBe(
      '<section data-stack=""><h1 data-hero="">Angarika</h1></section>',
    );
    expect(kit.render(document)).not.toBeNull();
  });

  it('подставляет безопасный fallback для незарегистрированного типа', () => {
    const kit = createReactBlockKit();
    kit.register(stackBlock, Stack);
    const markup = kit.renderToStaticMarkup({
      ...document,
      root: { ...document.root, children: [{ id: 'missing', type: 'section.missing', props: {} }] },
    });
    expect(markup).toContain('data-block-unknown="section.missing"');
    expect(markup).toContain('Неизвестный блок: section.missing');
  });

  it('валидирует документ через реестр kit и поддерживает slots', async () => {
    const kit = createReactBlockKit();
    kit.register(stackBlock, Stack).register(heroBlock, Hero);
    const result = await kit.validate({
      ...document,
      root: {
        ...document.root,
        slots: {
          below: [{ id: 'slot-hero', type: 'section.hero', props: { title: 'Slot' } }],
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.root.slots?.below).toHaveLength(1);

    const invalid = await kit.validate({
      contractVersion: 1,
      revision: 0,
      root: { id: 'hero', type: 'section.hero', props: { title: 123 } },
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.issues[0]).toMatchObject({ nodeId: 'hero', path: ['root', 'props', 'title'] });
    }
  });
});
