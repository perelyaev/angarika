#!/usr/bin/env node
/** Smoke: liveness/readiness для site и demo. */
const targets =
  process.argv.slice(2).length > 0
    ? process.argv.slice(2)
    : ['https://angarika.ru', 'https://demo.angarika.ru'];

let failed = false;

for (const base of targets) {
  for (const path of ['/livez', '/readyz']) {
    const url = `${base.replace(/\/$/, '')}${path}`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const ok = response.ok;
      console.log(`${ok ? 'ok' : 'FAIL'} ${url} ${String(response.status)}`);
      if (!ok) failed = true;
    } catch (error) {
      console.log(`FAIL ${url} ${error instanceof Error ? error.message : String(error)}`);
      failed = true;
    }
  }
}

process.exit(failed ? 1 : 0);
