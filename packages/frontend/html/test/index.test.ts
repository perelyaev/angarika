import { describe, expect, it } from 'vitest';
import { escapeHtml, html, raw, renderHtml, safeUrl } from '../src/index.js';

describe('html', () => {
  it('экранирует интерполяции по умолчанию', () => {
    const name = '<script>alert("x")</script>';

    expect(html`<p>${name}</p>`.value).toBe(
      '<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p>',
    );
  });

  it('вставляет Html без экранирования только через raw', () => {
    const trusted = raw('<strong>ok</strong>');

    expect(html`<div>${trusted}</div>`.value).toBe('<div><strong>ok</strong></div>');
    expect(html`<div>${'<strong>no</strong>'}</div>`.value).toBe(
      '<div>&lt;strong&gt;no&lt;/strong&gt;</div>',
    );
  });

  it('склеивает массивы и пропускает null/undefined/false', () => {
    const items = ['a', '<b>', null, undefined, false, 0];

    const rendered = html`${items}`;
    expect(rendered.value).toBe('a&lt;b&gt;0');
  });

  it('экранирует числа и отклоняет объекты', () => {
    expect(html`${42}`.value).toBe('42');
    expect(html`${10n}`.value).toBe('10');
    expect(html`${true}`.value).toBe('true');
    expect(() => html`${{ toString: () => '<x>' }}`).toThrow(TypeError);
    expect(() => html`${Symbol('x')}`).toThrow(TypeError);
    expect(() => html`${() => 'x'}`).toThrow(TypeError);
    expect(() => raw(42 as never)).toThrow(TypeError);
  });

  it('вкладывает Html в массивы и ловит циклы', () => {
    const bold = raw('<b>x</b>');
    expect(html`${[bold, ['y']]}`.value).toBe('<b>x</b>y');

    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    expect(() => html`${cyclic}`).toThrow(TypeError);
  });

  it('renderHtml идемпотентен для Html', () => {
    const node = html`<p>${'x'}</p>`;

    expect(renderHtml(node)).toBe('<p>x</p>');
    expect(renderHtml([node, 'y'])).toBe('<p>x</p>y');
  });

  it('escapeHtml покрывает спецсимволы', () => {
    expect(escapeHtml(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&#39;');
  });

  it('safeUrl разрешает http(s)/mailto и относительные, запрещает javascript/data', () => {
    expect(safeUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeUrl('/docs')).toBe('/docs');
    expect(safeUrl('mailto:user@example.com')).toBe('mailto:user@example.com');
    expect(() => safeUrl('javascript:alert(1)')).toThrow(TypeError);
    expect(() => safeUrl('data:text/html,x')).toThrow(TypeError);
    expect(() => safeUrl('https://example.com/\u0000')).toThrow(TypeError);
    expect(safeUrl('tel:+123', { protocols: ['tel:'] })).toBe('tel:+123');
  });
});
