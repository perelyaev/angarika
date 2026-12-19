/**
 * Поиск запуска сервера на верхнем уровне модуля приложения.
 *
 * `route:list`/`doctor` импортируют app-модуль, поэтому `app.listen(...)` или
 * `serve(app, ...)` вне функции запустят сервер прямо во время инспекции.
 * CLI не импортирует server-модуль вообще; здесь — защитная эвристика по
 * исходнику: скан учитывает комментарии, строки, шаблоны и глубину скобок,
 * чтобы находить только вызовы вне функций.
 */
export interface ServerStart {
  readonly kind: 'listen' | 'serve';
  readonly line: number;
}

/**
 * Копия исходника, где комментарии и строковые литералы заменены пробелами.
 *
 * Нужна для стилевых проверок по коду (`module.exports`, `exports.x`), чтобы
 * упоминание в комментарии или строке не меняло классификацию модуля.
 * Длина и переводы строк сохраняются.
 */
export function stripCommentsAndStrings(source: string): string {
  const out = source.split('');
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index += 1) {
      if (out[index] !== '\n') out[index] = ' ';
    }
  };

  let index = 0;
  let inTemplate = false;

  while (index < source.length) {
    const char = source.charAt(index);

    if (inTemplate) {
      if (char === '\\') {
        blank(index, index + 2);
        index += 2;
        continue;
      }
      blank(index, index + 1);
      if (char === '`') inTemplate = false;
      index += 1;
      continue;
    }

    if (char === '/' && source.charAt(index + 1) === '/') {
      const end = skipLineComment(source, index);
      blank(index, end);
      index = end;
      continue;
    }

    if (char === '/' && source.charAt(index + 1) === '*') {
      const end = skipBlockComment(source, index);
      blank(index, end);
      index = end;
      continue;
    }

    if (char === "'" || char === '"') {
      const end = skipString(source, index);
      blank(index, end);
      index = end;
      continue;
    }

    if (char === '`') {
      inTemplate = true;
      blank(index, index + 1);
      index += 1;
      continue;
    }

    index += 1;
  }

  return out.join('');
}

interface CodeFrame {
  readonly kind: 'code';
  depth: number;
  /** true — этот блок начался с `${` внутри шаблонной строки. */
  readonly templateExpression: boolean;
}

interface TemplateFrame {
  readonly kind: 'template';
}

type Frame = CodeFrame | TemplateFrame;

function countNewlines(source: string, from: number, to: number): number {
  let count = 0;
  for (let index = from; index < to; index += 1) {
    if (source.charAt(index) === '\n') count += 1;
  }

  return count;
}

function skipLineComment(source: string, index: number): number {
  const newline = source.indexOf('\n', index);
  return newline === -1 ? source.length : newline;
}

function skipBlockComment(source: string, index: number): number {
  const end = source.indexOf('*/', index + 2);
  return end === -1 ? source.length : end + 2;
}

function skipString(source: string, index: number): number {
  const quote = source.charAt(index);
  let current = index + 1;

  while (current < source.length) {
    const char = source.charAt(current);
    if (char === '\\') {
      current += 2;
      continue;
    }
    if (char === quote) return current + 1;
    if (char === '\n') return current + 1;
    current += 1;
  }

  return source.length;
}

function isCallAt(source: string, index: number, name: string): boolean {
  if (!source.startsWith(name, index)) return false;

  let cursor = index + name.length;
  while (cursor < source.length) {
    const char = source.charAt(cursor);
    if (char !== ' ' && char !== '\t' && char !== '\r' && char !== '\n') break;
    cursor += 1;
  }

  return source.charAt(cursor) === '(';
}

function isWordStart(source: string, index: number): boolean {
  if (index === 0) return true;

  return !/[\w$]/u.test(source.charAt(index - 1));
}

function hasServeImport(source: string): boolean {
  return /import\s+(?:type\s+)?[^;]*\bserve\b[^;]*from\s+['"]@angarika\/node['"]/u.test(source);
}

export function findTopLevelServerStart(source: string): ServerStart | null {
  const serveImported = hasServeImport(source);
  const stack: Frame[] = [{ kind: 'code', depth: 0, templateExpression: false }];

  let index = 0;
  let line = 1;

  while (index < source.length) {
    const frame = stack[stack.length - 1];
    if (frame === undefined) return null;

    const char = source.charAt(index);

    if (frame.kind === 'template') {
      if (char === '\\') {
        index += 2;
        continue;
      }
      if (char === '`') {
        stack.pop();
        index += 1;
        continue;
      }
      if (char === '$' && source.charAt(index + 1) === '{') {
        stack.push({ kind: 'code', depth: 0, templateExpression: true });
        index += 2;
        continue;
      }
      if (char === '\n') line += 1;
      index += 1;
      continue;
    }

    if (char === '/' && source.charAt(index + 1) === '/') {
      const end = skipLineComment(source, index);
      line += countNewlines(source, index, end);
      index = end;
      continue;
    }

    if (char === '/' && source.charAt(index + 1) === '*') {
      const end = skipBlockComment(source, index);
      line += countNewlines(source, index, end);
      index = end;
      continue;
    }

    if (char === "'" || char === '"') {
      const end = skipString(source, index);
      line += countNewlines(source, index, end);
      index = end;
      continue;
    }

    if (char === '`') {
      stack.push({ kind: 'template' });
      index += 1;
      continue;
    }

    const topLevel = stack.length === 1 && frame.depth === 0;

    if (
      topLevel &&
      char === '.' &&
      isWordStart(source, index + 1) &&
      isCallAt(source, index + 1, 'listen')
    ) {
      return { kind: 'listen', line };
    }

    if (
      topLevel &&
      serveImported &&
      char === 's' &&
      isWordStart(source, index) &&
      isCallAt(source, index, 'serve')
    ) {
      return { kind: 'serve', line };
    }

    if (char === '{') {
      frame.depth += 1;
    } else if (char === '}') {
      if (frame.depth > 0) {
        frame.depth -= 1;
      } else if (frame.templateExpression && stack.length > 1) {
        stack.pop();
      }
    } else if (char === '\n') {
      line += 1;
    }

    index += 1;
  }

  return null;
}
