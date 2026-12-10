#!/usr/bin/env node
import { ExitCode } from './errors.js';
import { runCli } from './run.js';

const controller = new AbortController();
let stopping = false;

/**
 * Первый SIGINT/SIGTERM — graceful shutdown через AbortSignal (команды
 * дренируют ресурсы и сами выбирают код). Второй — немедленный exit 130:
 * повторный Ctrl+C не должен ждать зависший handler/drain.
 */
function onSignal(): void {
  if (stopping) {
    process.exit(ExitCode.Interrupted);
  }

  stopping = true;
  controller.abort();
}

process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

const code = await runCli(process.argv.slice(2), { signal: controller.signal });
process.exitCode = code;
