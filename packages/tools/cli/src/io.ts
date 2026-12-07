/** Куда CLI пишет данные (stdout) и логи/ошибки (stderr). */
export interface CliWriters {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

export interface CliIo {
  readonly color: boolean;
  readonly json: boolean;
  readonly interactive: boolean;
  /** Строка данных в stdout: добавляет перевод строки. */
  out(text: string): void;
  /** Строка лога/ошибки в stderr: добавляет перевод строки. */
  err(text: string): void;
  /** JSON-данные в stdout с отступом 2 — стабильный машинный формат. */
  outJson(value: unknown): void;
}

export interface IoOptions {
  readonly color?: boolean;
  readonly json?: boolean;
  readonly interactive?: boolean;
}

export function createIo(writers: CliWriters, options: IoOptions = {}): CliIo {
  return {
    color: options.color === true,
    json: options.json === true,
    interactive: options.interactive !== false,
    out(text: string): void {
      writers.out(`${text}\n`);
    },
    err(text: string): void {
      writers.err(`${text}\n`);
    },
    outJson(value: unknown): void {
      writers.out(`${JSON.stringify(value, null, 2)}\n`);
    },
  };
}

export type ColorStyle = 'bold' | 'dim' | 'red' | 'green' | 'yellow' | 'cyan';

const ANSI: Record<ColorStyle, readonly [number, number]> = {
  bold: [1, 22],
  dim: [2, 22],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  cyan: [36, 39],
};

/** ANSI-код только при включённом цвете: NO_COLOR/--no-color/не-TTY выключают его. */
export function paint(io: CliIo, style: ColorStyle, text: string): string {
  if (!io.color) return text;

  const [open, close] = ANSI[style];
  return `\u001B[${String(open)}m${text}\u001B[${String(close)}m`;
}

/** Простая ASCII-таблица без рамок: заголовок, разделитель, строки. */
export function renderTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = headers.map((header) => header.length);

  for (const row of rows) {
    row.forEach((cell, index) => {
      const width = widths[index] ?? 0;
      if (cell.length > width) widths[index] = cell.length;
    });
  }

  const renderLine = (cells: readonly string[]): string =>
    cells
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join('  ')
      .trimEnd();

  const output = [renderLine(headers), renderLine(widths.map((width) => '-'.repeat(width)))];

  for (const row of rows) output.push(renderLine(row));

  return output.join('\n');
}
