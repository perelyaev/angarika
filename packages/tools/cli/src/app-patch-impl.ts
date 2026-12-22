import ts from 'typescript';

export interface AppRegistrationRecipe {
  /** Модуль, из которого импортируется функция подключения (например, `./pwa.js`). */
  readonly importModule: string;
  /** Имя именованного экспорта (например, `registerPwa`). */
  readonly importName: string;
  /** Функция создания приложения (например, `createApp`). */
  readonly factoryName: string;
}

export interface AppPatch {
  readonly content: string;
  readonly changed: boolean;
  readonly mounted: boolean;
  readonly reason: string;
}

interface AppCandidate {
  readonly name: string;
  readonly declaration: ts.VariableDeclaration;
  readonly statement: ts.VariableStatement;
}

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => {
    walk(child, visit);
  });
}

function isFactoryInitializer(expression: ts.Expression | undefined, factoryName: string): boolean {
  let current: ts.Expression | undefined = expression;
  while (current !== undefined) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
    } else if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
      current = current.expression;
    } else if (ts.isNonNullExpression(current)) {
      current = current.expression;
    } else if (ts.isPropertyAccessExpression(current)) {
      current = current.expression;
    } else if (ts.isCallExpression(current)) {
      // `createApp().routes()` возвращает IR, а не приложение: такой
      // кандидат не должен принимать registerPwa.
      if (
        ts.isPropertyAccessExpression(current.expression) &&
        TERMINAL_FACTORY_METHODS.has(current.expression.name.text)
      ) {
        return false;
      }
      if (ts.isIdentifier(current.expression) && current.expression.text === factoryName)
        return true;
      current = current.expression;
    } else {
      return false;
    }
  }
  return false;
}

/** Методы результата фабрики, которые возвращают не App. */
const TERMINAL_FACTORY_METHODS = new Set(['routes']);

function isExported(statement: ts.VariableStatement): boolean {
  return (
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true
  );
}

function existingNamedImport(
  sourceFile: ts.SourceFile,
  recipe: AppRegistrationRecipe,
): string | undefined {
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== recipe.importModule
    ) {
      continue;
    }
    const clause = statement.importClause;
    if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
    const bindings = clause.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.isTypeOnly) continue;
      const imported = (element.propertyName ?? element.name).text;
      if (imported === recipe.importName) return element.name.text;
    }
  }
  return undefined;
}

function selectAppCandidate(
  candidates: readonly AppCandidate[],
  served: ReadonlySet<string>,
  defaultExports: ReadonlySet<string>,
): AppCandidate | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];
  const servedMatches = candidates.filter((candidate) => served.has(candidate.name));
  if (servedMatches.length === 1) return servedMatches[0];
  if (servedMatches.length > 1) return undefined;
  const defaultMatches = candidates.filter((candidate) => defaultExports.has(candidate.name));
  if (defaultMatches.length === 1) return defaultMatches[0];
  if (defaultMatches.length > 1) return undefined;
  const exportedMatches = candidates.filter((candidate) => isExported(candidate.statement));
  return exportedMatches.length === 1 ? exportedMatches[0] : undefined;
}

/**
 * Подключает рецепт (например, registerPwa) к приложению через AST.
 *
 * Вызов вставляется после объявления выбранного app, а не перед serve():
 * это сохраняет безусловность регистрации внутри `if (import.meta.main)`,
 * отступы блока, переводы строк и ведущие комментарии/директивы.
 */
export function patchAppRegistration(source: string, recipe: AppRegistrationRecipe): AppPatch {
  const sourceFile = parse(source);
  const identifiers = new Set<string>();
  const candidates: AppCandidate[] = [];
  const served = new Set<string>();
  const defaultExports = new Set<string>();

  walk(sourceFile, (node) => {
    if (ts.isIdentifier(node)) identifiers.add(node.text);
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          isFactoryInitializer(declaration.initializer, recipe.factoryName)
        ) {
          candidates.push({ name: declaration.name.text, declaration, statement: node });
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'serve' &&
      node.arguments[0] !== undefined &&
      ts.isIdentifier(node.arguments[0])
    ) {
      served.add(node.arguments[0].text);
    }
    if (ts.isExportAssignment(node) && !node.isExportEquals && ts.isIdentifier(node.expression)) {
      defaultExports.add(node.expression.text);
    }
  });

  const existingLocal = existingNamedImport(sourceFile, recipe);
  let callName: string;
  let importLine: string | undefined;
  if (existingLocal !== undefined) {
    callName = existingLocal;
  } else {
    callName = recipe.importName;
    if (identifiers.has(callName)) {
      const capitalized = recipe.importName.charAt(0).toUpperCase() + recipe.importName.slice(1);
      const base =
        recipe.importName === 'registerPwa'
          ? 'registerAngarikaPwa'
          : `registerAngarika${capitalized}`;
      callName = base;
      let suffix = 2;
      while (identifiers.has(callName)) {
        callName = `${base}${String(suffix)}`;
        suffix += 1;
      }
    }
    const specifier =
      callName === recipe.importName ? recipe.importName : `${recipe.importName} as ${callName}`;
    importLine = `import { ${specifier} } from '${recipe.importModule}';`;
  }

  const calledNames: string[] = [];
  walk(sourceFile, (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === callName
    ) {
      calledNames.push(node.expression.text);
    }
  });
  if (calledNames.includes(callName)) {
    return { content: source, changed: false, mounted: true, reason: `${callName} уже подключён` };
  }

  const target = selectAppCandidate(candidates, served, defaultExports);
  if (target === undefined) {
    return {
      content: source,
      changed: false,
      mounted: false,
      reason:
        candidates.length === 0
          ? `не найден const app = ${recipe.factoryName}(...)`
          : `несколько ${recipe.factoryName}(...) — не удалось однозначно выбрать приложение`,
    };
  }

  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const edits: { readonly position: number; readonly text: string }[] = [];

  if (importLine !== undefined) {
    let importPosition: number;
    let importText: string;
    let directiveEnd = -1;
    for (const statement of sourceFile.statements) {
      if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) {
        directiveEnd = statement.getEnd();
      } else {
        break;
      }
    }
    if (directiveEnd >= 0) {
      const lineEnd = source.indexOf('\n', directiveEnd);
      importPosition = lineEnd === -1 ? source.length : lineEnd + 1;
      importText = `${importLine}${eol}`;
    } else if (sourceFile.statements[0] !== undefined) {
      importPosition = sourceFile.statements[0].getStart(sourceFile);
      importText = `${importLine}${eol}`;
    } else {
      importPosition = source.length;
      importText = `${source.length > 0 && !source.endsWith('\n') ? eol : ''}${importLine}${eol}`;
    }
    edits.push({ position: importPosition, text: importText });
  }

  const statementStart = target.statement.getStart(sourceFile);
  const lineStart = source.lastIndexOf('\n', statementStart - 1) + 1;
  const indent = /^\s*/u.exec(source.slice(lineStart, statementStart))?.[0] ?? '';
  const callLine = `${indent}${callName}(${target.name});`;
  const lineEnd = source.indexOf('\n', target.statement.getEnd());
  const callInsertion =
    lineEnd === -1
      ? { position: source.length, text: `${source.endsWith('\n') ? '' : eol}${callLine}` }
      : { position: lineEnd + 1, text: `${callLine}${eol}` };
  edits.push(callInsertion);

  let content = source;
  for (const edit of edits.sort((left, right) => right.position - left.position)) {
    content = content.slice(0, edit.position) + edit.text + content.slice(edit.position);
  }

  return {
    content,
    changed: true,
    mounted: true,
    reason: `${callName}(${target.name}) вставлен после объявления app`,
  };
}

/**
 * Находит уже объявленные HTTP/WS-маршруты из списка, не выполняя код.
 *
 * Поддерживаются строковые литералы, шаблоны без подстановок и локальные
 * константы (`const ROUTE = '/offline'; app.get(ROUTE)`). Для `on` метод —
 * первый аргумент, поэтому путь ищется среди всех разрешимых строковых
 * аргументов вызова (поддерживаются и `app.on('GET', path)`, и обратный
 * порядок аргументов).
 */
export function findRegisteredRoutes(source: string, routes: readonly string[]): string[] {
  const sourceFile = parse(source);
  const found = new Set<string>();
  const stringConstants = collectStringConstants(sourceFile);

  const resolvePath = (node: ts.Expression | undefined): string | undefined => {
    if (node === undefined) return undefined;

    let current: ts.Expression = node;
    while (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      current = current.expression;
    }

    if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) {
      return current.text;
    }
    if (ts.isIdentifier(current)) return stringConstants.get(current.text);
    return undefined;
  };

  walk(sourceFile, (node) => {
    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression) ||
      !['get', 'on', 'ws'].includes(node.expression.name.text)
    ) {
      return;
    }

    for (const argument of node.arguments) {
      const path = resolvePath(argument);
      if (path !== undefined && routes.includes(path)) found.add(path);
    }
  });
  return routes.filter((route) => found.has(route));
}

/** Локальные `const NAME = 'literal'` / `const NAME = \`literal\``. */
function collectStringConstants(sourceFile: ts.SourceFile): ReadonlyMap<string, string> {
  const constants = new Map<string, string>();
  walk(sourceFile, (node) => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return;
    const initializer = node.initializer;
    if (initializer === undefined) return;
    if (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)) {
      constants.set(node.name.text, initializer.text);
    }
  });
  return constants;
}

/**
 * Локальные (`./`, `../`) импорты и реэкспорты модуля.
 *
 * Нужны, чтобы `add pwa` видел маршруты, объявленные не в самом `app.ts`,
 * а в подключённых файлах (`import './routes/pwa.js'`).
 */
export function collectRelativeImportSpecifiers(source: string): string[] {
  const sourceFile = parse(source);
  const specifiers = new Set<string>();

  const addSpecifier = (node: ts.Expression | undefined): void => {
    if (node !== undefined && ts.isStringLiteral(node)) {
      const value = node.text;
      if (value.startsWith('./') || value.startsWith('../')) specifiers.add(value);
    }
  };

  walk(sourceFile, (node) => {
    if (ts.isImportDeclaration(node)) addSpecifier(node.moduleSpecifier);
    else if (ts.isExportDeclaration(node)) addSpecifier(node.moduleSpecifier);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      addSpecifier(node.arguments[0]);
    }
  });

  return [...specifiers];
}
