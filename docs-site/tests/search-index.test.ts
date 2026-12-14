import { describe, expect, it } from 'vitest';
import { markdownSections, plainHtml } from '../scripts/search-index-lib.mjs';

describe('search index builder', () => {
  it('удаляет pre, но сохраняет inline code', () => {
    const sections = markdownSections(
      '<h1>T</h1><p>Intro <code>pages:build</code></p>' +
        '<h2 id="a">A</h2><p>Use <code>createPageHandler</code></p>' +
        '<pre><code>secret code</code></pre>',
    );

    expect(sections[0]).toEqual({ anchor: '', text: 'T Intro pages:build' });
    expect(sections[1]?.text).toContain('createPageHandler');
    expect(sections[1]?.text).not.toContain('secret code');
  });

  it('режет секции по h2 id и декодирует сущности', () => {
    const sections = markdownSections(
      '<p>A &amp; B &lt;x&gt;</p><h2 id="one">One</h2><p>First</p><h2 id="two">Two</h2><p>Second</p>',
    );

    expect(sections).toEqual([
      { anchor: '', text: 'A & B <x>' },
      { anchor: 'one', text: 'One First' },
      { anchor: 'two', text: 'Two Second' },
    ]);
    expect(plainHtml('<p>&lt;html&gt;</p>')).toBe('<html>');
  });
});
