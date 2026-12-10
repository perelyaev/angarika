import { afterEach, describe, expect, it } from 'vitest';
import { CliError } from '../src/errors.js';
import { buildProjectPages, projectDeclaresRenderPackage } from '../src/pages.js';
import { createTempDir, removeTempDirs } from './helpers.js';

afterEach(removeTempDirs);

describe('pages:build helper', () => {
  it('видит @angarika/render-react в dependencies/devDependencies', () => {
    expect(
      projectDeclaresRenderPackage({ dependencies: { '@angarika/render-react': '^1.8.4' } }),
    ).toBe(true);
    expect(
      projectDeclaresRenderPackage({ devDependencies: { '@angarika/render-react': '^1.8.4' } }),
    ).toBe(true);
    expect(projectDeclaresRenderPackage({ dependencies: { '@angarika/core': '^1.8.4' } })).toBe(
      false,
    );
  });

  it('даёт действие, если renderer не установлен', async () => {
    const directory = await createTempDir();

    await expect(buildProjectPages(directory)).rejects.toBeInstanceOf(CliError);
    await expect(buildProjectPages(directory)).rejects.toThrow(/@angarika\/render-react/u);
  });
});
