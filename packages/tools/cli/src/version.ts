/**
 * Минимальная проверка semver-диапазонов без зависимостей.
 *
 * Поддерживаются формы, которые реально встречаются в engines и зависимостях
 * Angarika-проектов: `>=24`, `^1.0.1`, `~1.2`, `24.x`, точная версия,
 * несколько условий через пробел, альтернативы через `||`. Для неизвестной
 * формы возвращается null — doctor покажет warn, а не ложный fail.
 */
export interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const TOKEN = /^(>=|<=|>|<|=|\^|~)?v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/u;

export function parseVersion(input: string): ParsedVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(input.trim());
  if (match === null) return null;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isInteger)) return null;

  return { major, minor, patch };
}

export function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

function version(major: number, minor: number, patch: number): ParsedVersion {
  return { major, minor, patch };
}

function isWildcard(part: string | undefined): boolean {
  return part === undefined || part === 'x' || part === '*';
}

interface Bounds {
  readonly lower: ParsedVersion;
  readonly upper: ParsedVersion;
  /** Сравнение на равенство нужно только для `=` с частичной версией. */
  readonly exact: boolean;
}

function tokenBounds(token: string): { readonly operator: string; readonly bounds: Bounds } | null {
  const match = TOKEN.exec(token);
  if (match === null) return null;

  const operator = match[1] ?? '=';
  const major = Number(match[2]);
  const minorPart = match[3];
  const patchPart = match[4];

  if (!Number.isInteger(major)) return null;

  if (isWildcard(minorPart)) {
    return {
      operator,
      bounds: {
        lower: version(major, 0, 0),
        upper: version(major + 1, 0, 0),
        exact: false,
      },
    };
  }

  const minor = Number(minorPart);
  if (!Number.isInteger(minor)) return null;

  if (isWildcard(patchPart)) {
    return {
      operator,
      bounds: {
        lower: version(major, minor, 0),
        upper: version(major, minor + 1, 0),
        exact: false,
      },
    };
  }

  const patch = Number(patchPart);
  if (!Number.isInteger(patch)) return null;

  const lower = version(major, minor, patch);
  let upper = version(major, minor + 1, 0);

  if (operator === '^') {
    upper = major > 0 ? version(major + 1, 0, 0) : version(0, minor + 1, 0);
  }

  return { operator, bounds: { lower, upper, exact: true } };
}

function satisfiesToken(target: ParsedVersion, token: string): boolean | null {
  const parsed = tokenBounds(token);
  if (parsed === null) return null;

  const { operator, bounds } = parsed;
  const atLeastLower = compareVersions(target, bounds.lower) >= 0;
  const belowUpper = compareVersions(target, bounds.upper) < 0;

  switch (operator) {
    case '=':
      return bounds.exact
        ? compareVersions(target, bounds.lower) === 0
        : atLeastLower && belowUpper;
    case '>=':
      return atLeastLower;
    case '>':
      return bounds.exact ? compareVersions(target, bounds.lower) > 0 : !belowUpper;
    case '<':
      return compareVersions(target, bounds.lower) < 0;
    case '<=':
      return bounds.exact ? compareVersions(target, bounds.lower) <= 0 : belowUpper;
    case '^':
    case '~':
      return atLeastLower && belowUpper;
    default:
      return null;
  }
}

function satisfiesConjunction(target: ParsedVersion, range: string): boolean | null {
  const tokens = range.split(/\s+/u).filter((token) => token !== '');
  if (tokens.length === 0) return null;

  let unknown = false;
  for (const token of tokens) {
    const result = satisfiesToken(target, token);
    if (result === null) unknown = true;
    else if (!result) return false;
  }

  return unknown ? null : true;
}

/** true/false — проверено; null — диапазон не поддержан, решает вызывающий. */
export function satisfiesRange(inputVersion: string, range: string): boolean | null {
  const target = parseVersion(inputVersion);
  if (target === null) return null;

  const trimmed = range.trim();
  if (trimmed === '' || trimmed === '*' || trimmed === 'latest') return true;

  const alternatives = trimmed
    .split('||')
    .map((alternative) => alternative.trim())
    .filter((alternative) => alternative !== '');
  if (alternatives.length === 0) return null;

  let unknown = false;
  for (const alternative of alternatives) {
    const result = satisfiesConjunction(target, alternative);
    if (result === true) return true;
    if (result === null) unknown = true;
  }

  return unknown ? null : false;
}

/** Нормализованная версия из диапазона: `^1.0.1` → `1.0.1`, `>=2` → `2`. */
export function versionFromRange(range: string): string | null {
  const match = /(\d+(?:\.\d+){0,2})/u.exec(range.trim());
  return match?.[1] ?? null;
}
