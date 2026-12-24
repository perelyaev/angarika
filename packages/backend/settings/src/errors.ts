import type { SettingsIssue } from './types.js';

/** Значение не прошло схему; в сообщении и деталях нет исходного значения. */
export class SettingsValidationError extends Error {
  readonly issues: readonly SettingsIssue[];

  constructor(message: string, issues: readonly SettingsIssue[]) {
    super(message);
    this.name = 'SettingsValidationError';
    this.issues = issues;
  }
}

/** Версия в хранилище разошлась с ожидаемой: чужое изменение не перетёрто. */
export class SettingsConflictError extends Error {
  readonly expectedVersion: number;
  readonly currentVersion: number;

  constructor(expectedVersion: number, currentVersion: number) {
    super(
      `Версия настроек устарела: ожидалась ${String(expectedVersion)}, текущая ${String(currentVersion)}`,
    );
    this.name = 'SettingsConflictError';
    this.expectedVersion = expectedVersion;
    this.currentVersion = currentVersion;
  }
}
