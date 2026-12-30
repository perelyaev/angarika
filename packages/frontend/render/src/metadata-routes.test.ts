import { describe, expect, it } from 'vitest';
import { renderRobots, renderSitemap } from './metadata-routes.js';

describe('metadata routes', () => {
  it('рендерит sitemap с экранированием и датой', () => {
    const xml = renderSitemap([
      {
        url: 'https://example.com/?a=1&b=2',
        lastModified: new Date('2026-12-30T00:00:00.000Z'),
        changeFrequency: 'daily',
        priority: 0.8,
      },
    ]);

    expect(xml).toContain('<loc>https://example.com/?a=1&amp;b=2</loc>');
    expect(xml).toContain('<lastmod>2026-12-30T00:00:00.000Z</lastmod>');
    expect(xml).toContain('<changefreq>daily</changefreq>');
    expect(xml).toContain('<priority>0.8</priority>');
  });

  it('отклоняет невалидный priority', () => {
    expect(() => renderSitemap([{ url: 'https://example.com/', priority: 2 }])).toThrow(
      /priority/u,
    );
  });

  it('отклоняет относительный URL и null-запись', () => {
    expect(() => renderSitemap([{ url: '/docs' }])).toThrow(/абсолютн/u);
    expect(() => renderSitemap([null as never])).toThrow(/объектом/u);
  });

  it('рендерит robots с несколькими правилами', () => {
    const text = renderRobots({
      rules: [
        { userAgent: '*', disallow: ['/admin', '/private'] },
        { userAgent: 'GPTBot', allow: '/' },
      ],
      sitemap: ['https://example.com/sitemap.xml'],
    });

    expect(text).toContain('User-agent: *');
    expect(text).toContain('Disallow: /admin');
    expect(text).toContain('User-agent: GPTBot');
    expect(text).toContain('Sitemap: https://example.com/sitemap.xml');
  });

  it('запрещает CRLF в robots', () => {
    expect(() => renderRobots({ rules: { userAgent: '*\nDisallow: /secret' } })).toThrow(
      /управляющие/u,
    );
  });

  it('ограничивает размер sitemap', () => {
    const many = Array.from({ length: 50_001 }, (_, index) => ({
      url: `https://example.com/${String(index)}`,
    }));
    expect(() => renderSitemap(many)).toThrow(/50 000/u);
    expect(() => renderSitemap([{ url: `https://example.com/${'a'.repeat(2_050)}` }])).toThrow(
      /2048/u,
    );
  });
});
