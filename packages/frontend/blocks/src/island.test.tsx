import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ISLAND_PROPS_BYTES, defineIsland } from './island.js';

interface CopyProps extends Record<string, unknown> {
  readonly code: string;
  readonly label: string;
}

function Copy({ code, label }: CopyProps): ReactElement {
  return (
    <div>
      <button type="button" hidden>
        {label}
      </button>
      <code>{code}</code>
    </div>
  );
}

const CopyIsland = defineIsland<CopyProps>({ name: 'quickstart-copy', component: Copy });

describe('defineIsland', () => {
  it('рендерит границу, JSON-props и серверную разметку', () => {
    const markup = renderToStaticMarkup(
      <CopyIsland code="npm create angarika@latest app" label="Скопировать" />,
    );

    expect(markup).toContain('data-island="quickstart-copy"');
    expect(markup).toContain('data-island-state="pending"');
    expect(markup).toContain('<script type="application/json" data-island-props="">');
    expect(markup).toContain('>{"code":"npm create angarika@latest app"');
    expect(markup).toContain('<button type="button" hidden="">Скопировать</button>');
    expect(CopyIsland.island.name).toBe('quickstart-copy');
  });

  it('экранирует `<`, чтобы payload не закрыл script', () => {
    const markup = renderToStaticMarkup(
      <CopyIsland code={'</script><img src=x onerror="alert(1)">'} label="Скопировать" />,
    );

    expect(markup).not.toContain('</script><img');
    expect(markup.match(/<\/script>/gu)).toHaveLength(1);
    expect(markup).toContain('\\u003c/script>');
  });

  it('отклоняет не-JSON props вместо тихой потери данных', () => {
    const WithDate = defineIsland<Record<string, unknown>>({
      name: 'with-date',
      component: () => <div />,
    });
    const WithUndefined = defineIsland<Record<string, unknown>>({
      name: 'with-undefined',
      component: () => <div />,
    });
    const WithFunction = defineIsland<Record<string, unknown>>({
      name: 'with-function',
      component: () => <div />,
    });
    const WithNaN = defineIsland<Record<string, unknown>>({
      name: 'with-nan',
      component: () => <div />,
    });
    const WithCircular = defineIsland<Record<string, unknown>>({
      name: 'with-circular',
      component: () => <div />,
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(() => renderToStaticMarkup(<WithDate when={new Date()} />)).toThrow(/JSON-значения/u);
    expect(() => renderToStaticMarkup(<WithUndefined value={undefined} />)).toThrow(
      /=== undefined/u,
    );
    expect(() => renderToStaticMarkup(<WithFunction onClick={() => undefined} />)).toThrow(
      /JSON-значения/u,
    );
    expect(() => renderToStaticMarkup(<WithNaN value={Number.NaN} />)).toThrow(/конечным/u);
    expect(() => renderToStaticMarkup(<WithCircular value={circular} />)).toThrow(/циклические/u);
  });

  it('ограничивает размер payload и проверяет объявление острова', () => {
    const Small = defineIsland<Record<string, unknown>>({
      name: 'small-island',
      component: () => <div />,
      maxPropsBytes: 32,
    });

    expect(() => renderToStaticMarkup(<Small text={'x'.repeat(32)} />)).toThrow(/больше 32/u);
    expect(DEFAULT_ISLAND_PROPS_BYTES).toBe(8192);
    expect(() => defineIsland({ name: 'Bad Name', component: () => <div /> })).toThrow(TypeError);
    expect(() =>
      defineIsland({
        name: 'ok-name',
        component: undefined as unknown as () => ReactElement,
      }),
    ).toThrow(TypeError);
    expect(() =>
      defineIsland({ name: 'ok-name', component: () => <div />, maxPropsBytes: 0 }),
    ).toThrow(/maxPropsBytes/u);
  });
});
