#!/usr/bin/env node
import { ExitCode } from './errors.js';
import { runCli } from './run.js';

const controller = new AbortController();

process.once('SIGINT', () => {
  controller.abort();
});
process.once('SIGTERM', () => {
  controller.abort();
});

const code = await runCli(process.argv.slice(2), { signal: controller.signal });
process.exitCode = controller.signal.aborted ? ExitCode.Interrupted : code;
