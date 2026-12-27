import { describe, expect, it } from 'vitest';
import { escapeHtml, html, raw, renderHtml } from '../src/index.js';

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
    expect(() => html`${{ toString: () => '<x>' }}`).toThrow(TypeError);
  });

  it('renderHtml идемпотентен для Html', () => {
    const node = html`<p>${'x'}</p>`;

    expect(renderHtml(node)).toBe('<p>x</p>');
    expect(renderHtml([node, 'y'])).toBe('<p>x</p>y');
  });

  it('escapeHtml покрывает спецсимволы', () => {
    expect(escapeHtml(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&#39;');
  });
});
