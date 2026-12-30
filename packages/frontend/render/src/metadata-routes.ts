import type { App } from '@angarika/core';
import { PageBuildError } from './errors.js';

export interface SitemapEntry {
  readonly url: string;
  readonly lastModified?: string | Date;
  readonly changeFrequency?:
    'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  readonly priority?: number;
}

export type Sitemap = readonly SitemapEntry[];

export interface RobotsRule {
  readonly userAgent: string;
  readonly allow?: string | readonly string[];
  readonly disallow?: string | readonly string[];
}

export interface Robots {
  readonly rules: RobotsRule | readonly RobotsRule[];
  readonly sitemap?: string | readonly string[];
  readonly host?: string;
}

const FREQUENCIES = new Set<string>([
  'always',
  'hourly',
  'daily',
  'weekly',
  'monthly',
  'yearly',
  'never',
]);

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function assertNoControl(value: string, field: string): string {
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code !== undefined && (code < 0x20 || code === 0x7f)) {
      throw new PageBuildError(`${field}: управляющие символы запрещены`);
    }
  }
  return value;
}

function toArray(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) throw new PageBuildError('ожидается строка или массив строк');
  return value.map((item: unknown) => {
    if (typeof item !== 'string') throw new PageBuildError('ожидается строка');
    return item;
  });
}

function robotsRules(value: Robots['rules']): RobotsRule[] {
  if (Array.isArray(value)) return [...(value as readonly RobotsRule[])];
  return [value as RobotsRule];
}

export function renderSitemap(entries: Sitemap): string {
  if (entries.length > 50_000) {
    throw new PageBuildError('sitemap: максимум 50 000 URL на файл');
  }
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];

  for (const raw of entries as readonly unknown[]) {
    if (typeof raw !== 'object' || raw === null) {
      throw new PageBuildError('sitemap: запись должна быть объектом');
    }
    const entry = raw as SitemapEntry;
    if (typeof entry.url !== 'string' || entry.url.trim() === '') {
      throw new PageBuildError('sitemap: url должен быть непустой строкой');
    }
    if (Buffer.byteLength(entry.url, 'utf8') > 2_048) {
      throw new PageBuildError('sitemap: url длиннее 2048 байт');
    }
    let parsed: URL;
    try {
      parsed = new URL(entry.url);
    } catch {
      throw new PageBuildError('sitemap: url должен быть абсолютным URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new PageBuildError('sitemap: url должен быть http(s) URL');
    }
    lines.push('  <url>');
    lines.push(`    <loc>${escapeXml(entry.url)}</loc>`);
    if (entry.lastModified !== undefined) {
      const value =
        entry.lastModified instanceof Date
          ? Number.isNaN(entry.lastModified.getTime())
            ? ''
            : entry.lastModified.toISOString()
          : entry.lastModified;
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
        throw new PageBuildError('sitemap: lastModified должен быть датой');
      }
      lines.push(`    <lastmod>${escapeXml(value)}</lastmod>`);
    }
    if (entry.changeFrequency !== undefined) {
      if (!FREQUENCIES.has(entry.changeFrequency)) {
        throw new PageBuildError('sitemap: неизвестный changeFrequency');
      }
      lines.push(`    <changefreq>${entry.changeFrequency}</changefreq>`);
    }
    if (entry.priority !== undefined) {
      if (
        typeof entry.priority !== 'number' ||
        !Number.isFinite(entry.priority) ||
        entry.priority < 0 ||
        entry.priority > 1
      ) {
        throw new PageBuildError('sitemap: priority должен быть числом 0..1');
      }
      lines.push(`    <priority>${String(entry.priority)}</priority>`);
    }
    lines.push('  </url>');
  }

  lines.push('</urlset>', '');
  return lines.join('\n');
}

export function renderRobots(value: Robots): string {
  const rawValue: unknown = value;
  if (typeof rawValue !== 'object' || rawValue === null) {
    throw new PageBuildError('robots: ожидается объект');
  }
  const rules = robotsRules(value.rules);
  if (rules.length === 0) throw new PageBuildError('robots: rules не должен быть пустым');

  const lines: string[] = [];
  for (const rawRule of rules as readonly unknown[]) {
    if (typeof rawRule !== 'object' || rawRule === null) {
      throw new PageBuildError('robots: правило должно быть объектом');
    }
    const rule = rawRule as RobotsRule;
    if (typeof rule.userAgent !== 'string' || rule.userAgent.trim() === '') {
      throw new PageBuildError('robots: userAgent должен быть непустой строкой');
    }
    lines.push(`User-agent: ${assertNoControl(rule.userAgent, 'robots: userAgent')}`);
    for (const allow of toArray(rule.allow)) {
      lines.push(`Allow: ${assertNoControl(allow, 'robots: allow')}`);
    }
    for (const disallow of toArray(rule.disallow)) {
      lines.push(`Disallow: ${assertNoControl(disallow, 'robots: disallow')}`);
    }
    lines.push('');
  }
  for (const sitemap of toArray(value.sitemap)) {
    lines.push(`Sitemap: ${assertNoControl(sitemap, 'robots: sitemap')}`);
  }
  if (value.host !== undefined) {
    lines.push(`Host: ${assertNoControl(value.host, 'robots: host')}`);
  }

  return `${lines.join('\n').replace(/\n+$/u, '')}\n`;
}

function defaultHandler(module: Record<string, unknown>, name: string): () => unknown {
  const handler: unknown = module.default;
  if (typeof handler !== 'function') {
    throw new TypeError(`${name}.js не экспортирует default`);
  }
  return handler as () => unknown;
}

export function mountMetadataRoutes(
  app: App,
  modules: {
    readonly sitemap?: Record<string, unknown>;
    readonly robots?: Record<string, unknown>;
  },
): void {
  if (modules.sitemap !== undefined) {
    const handler = defaultHandler(modules.sitemap, 'sitemap');
    app.get('/sitemap.xml', async () => {
      const value: unknown = await handler();
      if (!Array.isArray(value)) throw new PageBuildError('sitemap(): ожидается массив');
      return new Response(renderSitemap(value as Sitemap), {
        headers: {
          'content-type': 'application/xml; charset=utf-8',
          'cache-control': 'public, max-age=0, must-revalidate',
        },
      });
    });
  }

  if (modules.robots !== undefined) {
    const handler = defaultHandler(modules.robots, 'robots');
    app.get('/robots.txt', async () => {
      const value = (await handler()) as Robots;
      return new Response(renderRobots(value), {
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'public, max-age=0, must-revalidate',
        },
      });
    });
  }
}
