#!/usr/bin/env node
/**
 * Релиз монорепы: синхронный bump версий, changelog из conventional commits,
 * публикация «ядро → надстройщики».
 *
 * По умолчанию — dry-run: печатает план и ничего не пишет.
 * `--prepare` — bump + build + golden + changelog + commit, без публикации.
 * `--publish` — то же и сразу публикует (нужен npm-логин).
 *
 * Использование:
 *   node scripts/release.mjs patch|minor|major|x.y.z [--publish|--prepare] [--allow-published] [--skip-tests]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES_DIR = join(ROOT, 'packages', 'backend');
const FRONTEND_DIR = join(ROOT, 'packages', 'frontend');
const TOOLS_DIR = join(ROOT, 'packages', 'tools');
const CORE_INDEX = join(PACKAGES_DIR, 'core', 'src', 'index.ts');

/** На Windows pnpm — это pnpm.cmd: execFileSync не ищет по PATHEXT. */
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
/** npm CLI ходит в registry иначе, чем raw fetch: нужен как fallback проверки. */
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/**
 * Node 24 (CVE-2024-27980) запрещает spawn .cmd напрямую, поэтому на Windows
 * нужен shell. Аргументы — только наши: names/versions из манифестов.
 */
function runPnpm(args) {
  execFileSync(PNPM, args, {
    cwd: ROOT,
    stdio: 'inherit',
    ...(process.platform === 'win32' ? { shell: true } : {}),
  });
}

/** Синхронный вызов npm CLI с захватом stdout (аргументы — наши). */
function runNpmCapture(args) {
  return execFileSync(NPM, args, {
    cwd: ROOT,
    encoding: 'utf8',
    ...(process.platform === 'win32' ? { shell: true } : {}),
  }).trim();
}

/** Порядок публикации: ядро → всё, что от него зависит; инструменты — рядом. */
const PUBLISH_ORDER = [
  '@angarika/core',
  // Настройки автономны; admin зависит от settings и использует core как peer.
  '@angarika/settings',
  // Контракты данных и memory-адаптеры; core — только необязательный peer для ./feature.
  '@angarika/db',
  '@angarika/testing',
  '@angarika/mail',
  // Redis-адаптеры: RateLimitPort (core types) и очередь (db contracts).
  '@angarika/redis',
  // SQLite-адаптеры зависят от контрактов @angarika/db.
  '@angarika/sqlite',
  // PostgreSQL-адаптер тоже зависит только от контрактов @angarika/db.
  '@angarika/postgres',
  '@angarika/admin',
  '@angarika/console',
  '@angarika/blocks',
  '@angarika/node',
  '@angarika/auth',
  '@angarika/openapi',
  '@angarika/mcp',
  '@angarika/hub',
  '@angarika/websocket',
  '@angarika/client',
  // Адаптеры фронтенда зависят от контракта клиента (AbortSignal в init),
  // поэтому едут сразу после генератора.
  '@angarika/react',
  '@angarika/pwa',
  // SSR-страницы: runtime зависит только от core, React — peer.
  '@angarika/render',
  // Сканер src/app: зависит только от core (operationIdOf).
  '@angarika/approuter',
  // Острова: разметка + клиентский загрузчик, без зависимостей.
  '@angarika/islands',
  '@angarika/html',
  // UI-кит: только React peer, без зависимостей от других пакетов.
  '@angarika/ui',
  'create-angarika',
  '@angarika/cli',
];

const CHANGELOG_TYPES = [
  'feat',
  'fix',
  'perf',
  'refactor',
  'docs',
  'test',
  'bench',
  'build',
  'ci',
  'chore',
  'style',
];

/** Коммиты приватных модулей не публикуются в CHANGELOG (release.md). */
const PRIVATE_SUBJECT = /(billing|payments|YooKassa|ЮKassa|pollOutbox|getPayment)/iu;

function parseArgs(argv) {
  const mode = argv.find((argument) => !argument.startsWith('--')) ?? 'patch';

  return {
    mode,
    publish: argv.includes('--publish'),
    prepare: argv.includes('--prepare'),
    allowPublished: argv.includes('--allow-published'),
    skipTests: argv.includes('--skip-tests'),
  };
}

function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(
      `${name}: ожидается положительное число миллисекунд, получено ${JSON.stringify(raw)}`,
    );
  }
  return parsed;
}

/** Пост-проверка публикации: registry/CDN может отставать на минуты. */
const VERIFY_TIMEOUT_MS = envMs('RELEASE_VERIFY_TIMEOUT_MS', 600_000);
const VERIFY_INTERVAL_MS = envMs('RELEASE_VERIFY_INTERVAL_MS', 2_000);

function exec(command, args) {
  return execFileSync(command, args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function workspacePackages() {
  const packages = [];

  for (const directory of [PACKAGES_DIR, FRONTEND_DIR, TOOLS_DIR]) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;

      const manifestPath = join(directory, entry.name, 'package.json');
      if (!existsSync(manifestPath)) continue;

      const manifest = readJson(manifestPath);
      if (manifest.private === true) continue;

      packages.push({ dir: join(directory, entry.name), manifest, path: manifestPath });
    }
  }

  return packages;
}

export function bumpVersion(current, mode) {
  if (/^\d+\.\d+\.\d+$/u.test(mode)) return mode;

  const [major, minor, patch] = current.split('.').map(Number);
  if ([major, minor, patch].some((part) => !Number.isInteger(part))) {
    throw new Error(`неверная текущая версия: ${current}`);
  }

  if (mode === 'major') return `${String(major + 1)}.0.0`;
  if (mode === 'minor') return `${String(major)}.${String(minor + 1)}.0`;
  if (mode === 'patch') return `${String(major)}.${String(minor)}.${String(patch + 1)}`;

  throw new Error(`неизвестный режим версии: ${mode} (patch|minor|major|x.y.z)`);
}

export function parseCommits(raw) {
  return (
    raw
      .split('\n')
      .filter((line) => line.length > 0)
      // Приватные модули не попадают в публичный CHANGELOG даже как scope.
      .filter((line) => {
        const tab = line.indexOf('\t');
        return tab === -1 || !PRIVATE_SUBJECT.test(line.slice(tab + 1));
      })
      .map((line) => {
        const tab = line.indexOf('\t');
        const hash = line.slice(0, tab);
        const subject = line.slice(tab + 1);
        const match = /^(\w+)(?:\(([^)]*)\))?: (.*)$/u.exec(subject);
        const type = match?.[1] ?? 'other';

        return {
          hash,
          subject,
          type: CHANGELOG_TYPES.includes(type) ? type : 'other',
          scope: match?.[2] ?? '',
          text: match?.[3] ?? subject,
        };
      })
  );
}

export function formatChangelog(version, commits, date) {
  const groups = new Map();

  for (const commit of commits) {
    if (!groups.has(commit.type)) groups.set(commit.type, []);
    groups.get(commit.type).push(commit);
  }

  let output = `## [${version}] - ${date}\n\n`;

  for (const type of [...CHANGELOG_TYPES, 'other']) {
    const list = groups.get(type);
    if (list === undefined) continue;

    output += `### ${type}\n\n`;
    for (const commit of list) {
      const scope = commit.scope === '' ? '' : `**${commit.scope}**: `;
      output += `- ${scope}${commit.text} (${commit.hash})\n`;
    }
    output += '\n';
  }

  return output;
}

function lastTag() {
  try {
    return execFileSync('git', ['describe', '--tags', '--abbrev=0'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function collectCommits(from) {
  const range = from === null ? 'HEAD' : `${from}..HEAD`;
  return exec('git', ['log', range, '--pretty=format:%h\t%s']);
}

/**
 * Сетевой fetch с backoff: CDN/npm рвут соединения чаще, чем хотелось бы.
 * Каждый запрос ограничен по времени: без таймаута зависшее соединение
 * держит весь релиз, и дедлайн проверки не срабатывает.
 */
async function fetchWithRetry(url, label) {
  const attempts = 5;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });

      if (response.status >= 500 && attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
        continue;
      }

      return response;
    } catch (error) {
      if (attempt === attempts) {
        throw new Error(`${label}: сеть недоступна после ${String(attempts)} попыток`, {
          cause: error,
        });
      }

      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
    }
  }

  throw new Error(`${label}: retry без результата`);
}

/** Уже опубликованная версия — не ошибка повторного запуска. */
async function isPublished(name, version) {
  const response = await fetchWithRetry(
    `https://registry.npmjs.org/${encodeURIComponent(name)}`,
    `${name}@${version}`,
  );

  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`registry ${name}: HTTP ${String(response.status)}`);
  }

  const document = await response.json();
  const meta = document.versions?.[version];

  if (meta !== undefined) {
    await verifyTarball(name, version, meta);
    return true;
  }

  // CDN-край registry иногда отстаёт от записи: тот же пакет уже виден
  // npm CLI (другой путь к registry), а raw packument — ещё нет.
  return isPublishedViaNpm(name, version);
}

async function isPublishedViaNpm(name, version) {
  let meta;
  try {
    const raw = runNpmCapture([
      'view',
      `${name}@${version}`,
      'dist.integrity',
      'dist.tarball',
      '--json',
    ]);
    if (raw === '') return false;

    const parsed = JSON.parse(raw);
    meta = {
      dist: { integrity: parsed['dist.integrity'], tarball: parsed['dist.tarball'] },
    };
  } catch {
    return false;
  }

  await verifyTarball(name, version, meta);
  return true;
}

/**
 * Имя версии в registry ещё не значит, что tarball целый: при обрыве
 * возможна частичная запись. Сверяем dist.integrity с SHA-512 tarball;
 * при расхождении это не «пропустить», а явная ошибка с действием.
 */
async function verifyTarball(name, version, meta) {
  const tarball = meta.dist?.tarball;
  const integrity = meta.dist?.integrity;

  if (typeof tarball !== 'string' || typeof integrity !== 'string') {
    throw new Error(
      `${name}@${version}: registry не отдал dist.tarball/integrity — проверить пакет вручную`,
    );
  }

  // Cache-buster: у CDN может остаться 404 на свежий tarball.
  const cacheBusted = `${tarball}${tarball.includes('?') ? '&' : '?'}t=${String(Date.now())}`;
  const response = await fetchWithRetry(cacheBusted, `${name}@${version} tarball`);

  if (!response.ok) {
    throw new Error(`${name}@${version}: tarball ${tarball} — HTTP ${String(response.status)}`);
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

  if (actual !== integrity) {
    throw new Error(
      `${name}@${version}: dist.integrity не совпал с tarball — похоже на частичную ` +
        `запись в registry. Не публикуйте повторно молча: проверьте пакет и при необходимости ` +
        `свяжитесь с npm support.`,
    );
  }
}

/**
 * Ждёт, пока registry отдаст версию и tarball с совпадающим integrity.
 * Ошибки сети/частичной записи не считаются успехом; после дедлайна —
 * явная ошибка, и релиз не ставит тег.
 */
async function waitForPublished(name, version) {
  const deadline = Date.now() + VERIFY_TIMEOUT_MS;
  let lastError;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    try {
      if (await isPublished(name, version)) {
        console.log(`verified ${name}@${version} (${String(attempts)} проверок)`);
        return;
      }
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) {
      const suffix =
        lastError === undefined
          ? ''
          : `: ${lastError instanceof Error ? lastError.message : String(lastError)}`;
      throw new Error(
        `${name}@${version}: registry не подтвердил tarball за ${String(VERIFY_TIMEOUT_MS)} мс` +
          suffix,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, VERIFY_INTERVAL_MS));
  }
}

/** `VERSION` в ядре — публичный API; он не должен отставать от манифеста. */
function syncCoreVersion(version) {
  const source = readFileSync(CORE_INDEX, 'utf8');
  const pattern = /export const VERSION = '[^']+';/u;

  if (!pattern.test(source)) {
    throw new Error('core/src/index.ts: не найден export const VERSION');
  }

  const next = source.replace(pattern, `export const VERSION = '${version}';`);
  if (next !== source) writeFileSync(CORE_INDEX, next);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const rootManifest = readJson(join(ROOT, 'package.json'));
  const packages = workspacePackages();
  const version = bumpVersion(rootManifest.version, options.mode);

  if (options.publish && options.prepare) {
    throw new Error(
      '--prepare и --publish взаимоисключающие: подготовьте коммит, затем публикуйте из CI',
    );
  }

  if ((options.publish || options.prepare) && exec('git', ['status', '--porcelain']) !== '') {
    throw new Error('рабочее дерево грязное: закоммитьте изменения перед публикацией');
  }

  const commits = parseCommits(collectCommits(lastTag()));
  const changelog = formatChangelog(version, commits, new Date().toISOString().slice(0, 10));

  console.log(`version: ${rootManifest.version} → ${version} (${options.mode})`);
  console.log(`packages: ${String(packages.length)}`);
  console.log('publish order:', PUBLISH_ORDER.join(' → '));
  console.log('\nchangelog preview:\n');
  console.log(changelog);

  if (!options.publish && !options.prepare) {
    console.log('dry-run: ничего не записано (--prepare — коммит, --publish — публикация)');
    return;
  }

  if (!options.skipTests) {
    // CLI-тесты add ui читают packages/frontend/ui/copy, который генерируется
    // сборкой; в чистом клоне до build его нет. Готовим копию до тестов.
    const uiPrepare = join(ROOT, 'packages', 'frontend', 'ui', 'scripts', 'prepare-copy.mjs');
    if (existsSync(uiPrepare)) {
      execFileSync(process.execPath, [uiPrepare], { cwd: ROOT, stdio: 'inherit' });
    }

    console.log('tests...');
    runPnpm(['-r', 'test']);
  }

  // Документация финальна к этому моменту: llms.txt собирается до коммита
  // версии, чтобы карта попала в тот же релизный коммит.
  const llmsScript = join(ROOT, 'scripts', 'llms-txt.mjs');
  if (existsSync(llmsScript)) {
    execFileSync(process.execPath, [llmsScript], { cwd: ROOT, stdio: 'inherit' });
  }

  rootManifest.version = version;
  writeJson(join(ROOT, 'package.json'), rootManifest);

  for (const pkg of packages) {
    pkg.manifest.version = version;
    // Core-bound пакеты объявляют ядро peer'ом с точной линией релиза:
    // check:layers сверяет диапазон с версией core.
    const peers = pkg.manifest.peerDependencies;
    if (peers?.['@angarika/core'] !== undefined) {
      peers['@angarika/core'] = `^${version}`;
    }
    if (peers?.['@angarika/settings'] !== undefined) {
      peers['@angarika/settings'] = `^${version}`;
    }
    writeJson(pkg.path, pkg.manifest);
  }

  syncCoreVersion(version);

  // VERSION попадает в dist: без пересборки релиз уехал бы со старой версией
  // в публикуемых пакетах.
  console.log('build...');
  runPnpm(['-r', 'build']);

  // VERSION попадает в .d.ts ядра, поэтому golden и api-reference надо
  // пересобрать до релизного коммита: иначе CI падает уже после тега.
  for (const script of ['check-public-api.mjs', 'api-reference.mjs']) {
    const path = join(ROOT, 'scripts', script);
    if (existsSync(path)) {
      execFileSync(process.execPath, [path, '--update'], { cwd: ROOT, stdio: 'inherit' });
    }
  }

  const changelogPath = join(ROOT, 'CHANGELOG.md');
  const header = '# Changelog\n\n';
  const existingChangelog = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '';

  if (!existingChangelog.includes(`## [${version}]`)) {
    const previous = existingChangelog
      .replace(/^# Changelog\n\n/u, '')
      .replace(/^## \[Unreleased\][\s\S]*?(?=\n## \[|$)/u, '')
      .replace(/^\n+/u, '');
    writeFileSync(changelogPath, `${header}${changelog}${previous}`);
  } else {
    console.log(`changelog: запись для ${version} уже есть, не дублирую`);
  }

  // Детерминированный gate: версии, golden, CHANGELOG, file:-зависимости,
  // приватные утечки и свободная версия в registry. Без него релиз не коммитим.
  const reviewScript = join(ROOT, 'scripts', 'release-review.mjs');
  if (existsSync(reviewScript)) {
    console.log('release review...');
    const reviewArgs = [reviewScript, '--version', version, '--allow-dirty'];
    if (options.allowPublished) reviewArgs.push('--allow-published');
    try {
      execFileSync(process.execPath, reviewArgs, { cwd: ROOT, stdio: 'inherit' });
    } catch (error) {
      console.error(
        '\nrelease review не пройден. Если это свежий запуск до коммита — откатите bump (`git restore .`). Если публикация уже частично прошла — повторите с `--allow-published`.',
      );
      throw error;
    }
  }

  // Bump + changelog + коммит — до публикации: по этому коммиту ставится тег
  // только после того, как все пакеты реально уехали в registry.
  execFileSync('git', ['add', '-A'], { cwd: ROOT });

  if (exec('git', ['status', '--porcelain']) !== '') {
    execFileSync('git', ['commit', '-m', `chore(release): v${version}`], {
      cwd: ROOT,
      stdio: 'inherit',
    });
  } else {
    console.log('git: изменений нет, коммит не нужен');
  }

  if (options.prepare) {
    console.log(`подготовлено: ${version} (bump + build + golden + changelog + коммит)`);
    return;
  }

  for (const name of PUBLISH_ORDER) {
    const packageVersion = version;

    if (await isPublished(name, packageVersion)) {
      console.warn(`skip ${name}@${packageVersion}: уже опубликован`);
      continue;
    }

    console.log(`publish ${name}@${packageVersion}`);

    const publishArgs = ['--filter', name, 'publish', '--access', 'public', '--no-git-checks'];

    // 2FA интерактивно: OTP можно передать через NPM_OTP, чтобы серия
    // из PUBLISH_ORDER не упиралась в TTL кода.
    if (process.env['NPM_OTP'] !== undefined) {
      publishArgs.push('--otp', process.env['NPM_OTP']);
    }

    try {
      runPnpm(publishArgs);
    } catch (error) {
      // Повторный запуск: уже опубликованная версия — не ошибка серии.
      const message = String(error instanceof Error ? error.message : error);
      if (message.includes('already') || message.includes('EPUBLISHCONFLICT')) {
        console.warn(`skip ${name}@${packageVersion}: уже опубликован`);
      } else {
        throw error;
      }
    }

    // Публикация ещё не значит, что пакет уже доступен потребителю.
    // Проверяем версию + tarball integrity и не ставим тег до успеха всех.
    await waitForPublished(name, packageVersion);
  }

  // Тег — только после успешной публикации: он должен указывать на коммит,
  // который реально уехал в registry, а не на попытку.
  if (exec('git', ['tag', '--list', `v${version}`]) === '') {
    execFileSync('git', ['tag', `v${version}`], { cwd: ROOT });
    console.log(`тег v${version} создан`);
  } else {
    console.warn(`тег v${version} уже существует, не перезаписываю`);
  }

  console.log(`готово: ${version}`);
}

export { isPublished, PUBLISH_ORDER, verifyTarball, waitForPublished };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
