export interface PwaIcon {
  readonly src: string;
  readonly sizes: string;
  readonly type?: string;
  readonly purpose?: 'any' | 'maskable';
}

export interface PwaManifestConfig {
  readonly name: string;
  readonly shortName?: string;
  readonly description?: string;
  readonly startUrl?: string;
  readonly display?: 'standalone' | 'minimal-ui' | 'browser';
  readonly themeColor?: string;
  readonly backgroundColor?: string;
  readonly icons: readonly PwaIcon[];
}

export function buildManifest(config: PwaManifestConfig): string {
  if (config.name.trim() === '') throw new TypeError('manifest: name обязателен');
  if (config.icons.length === 0) throw new TypeError('manifest: нужен хотя бы один icon');
  if (!config.icons.some((icon) => icon.sizes.split(/\s+/u).includes('512x512'))) {
    throw new TypeError('manifest: нужен icon 512x512');
  }
  if (!config.icons.some((icon) => icon.sizes.split(/\s+/u).includes('192x192'))) {
    throw new TypeError('manifest: нужен icon 192x192');
  }

  return JSON.stringify(
    {
      name: config.name,
      short_name: config.shortName ?? config.name,
      ...(config.description === undefined ? {} : { description: config.description }),
      start_url: config.startUrl ?? '/',
      display: config.display ?? 'standalone',
      theme_color: config.themeColor ?? '#111111',
      background_color: config.backgroundColor ?? '#ffffff',
      icons: config.icons.map((icon) => ({
        src: icon.src,
        sizes: icon.sizes,
        ...(icon.type === undefined ? {} : { type: icon.type }),
        ...(icon.purpose === undefined ? {} : { purpose: icon.purpose }),
      })),
    },
    null,
    2,
  );
}
