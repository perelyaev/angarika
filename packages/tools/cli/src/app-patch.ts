/**
 * Ленивая обёртка над AST-патчером `app.ts`.
 *
 * `typescript` (~23 МБ) нужен только для `add pwa`, поэтому загружается
 * динамически: остальные команды CLI (включая `--version`) не платят за него
 * на старте.
 */

import type { AppPatch, AppRegistrationRecipe } from './app-patch-impl.js';

export type { AppPatch, AppRegistrationRecipe } from './app-patch-impl.js';

export async function patchAppRegistration(
  source: string,
  recipe: AppRegistrationRecipe,
): Promise<AppPatch> {
  const { patchAppRegistration: patch } = await import('./app-patch-impl.js');
  return patch(source, recipe);
}

export async function findRegisteredRoutes(
  source: string,
  routes: readonly string[],
): Promise<string[]> {
  const { findRegisteredRoutes: find } = await import('./app-patch-impl.js');
  return find(source, routes);
}

export async function collectRelativeImportSpecifiers(source: string): Promise<string[]> {
  const { collectRelativeImportSpecifiers: collect } = await import('./app-patch-impl.js');
  return collect(source);
}
