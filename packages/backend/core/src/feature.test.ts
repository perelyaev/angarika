import { describe, expect, it } from 'vitest';
import { createApp, defineFeature, type FeatureHealthStatus } from './index.js';

interface ProbeDeps {
  readonly log: string[];
  readonly gate?: Promise<void>;
  readonly failStart?: boolean;
  readonly failStop?: boolean;
  readonly healthStatus?: FeatureHealthStatus;
}

function probe(name: string) {
  return defineFeature({
    name,
    create(deps: ProbeDeps) {
      return {
        routes: [{ method: 'GET' as const, path: `/${name}`, handler: () => name }],
        async start() {
          await Promise.resolve();
          deps.log.push(`start:${name}`);
          if (deps.failStart === true) throw new Error(`${name} start failed`);
        },
        async stop() {
          await Promise.resolve();
          deps.log.push(`stop:${name}`);
          if (deps.gate !== undefined) await deps.gate;
          if (deps.failStop === true) throw new Error(`${name} stop failed`);
        },
        health: () => ({ status: deps.healthStatus ?? 'ok' }),
      };
    },
  });
}

describe('defineFeature + app.mount lifecycle', () => {
  it('маршруты доступны сразу; start/stop идемпотентны и идут в порядке монтирования/обратно', async () => {
    const log: string[] = [];
    const app = createApp().mount(probe('a'), { log }).mount(probe('b'), { log });

    const before = await app.fetch(new Request('http://feature.test/a'));
    expect(await before.text()).toBe('"a"');
    expect(log).toEqual([]);

    await app.start();
    await app.start();
    expect(log).toEqual(['start:a', 'start:b']);
    await expect(app.health()).resolves.toMatchObject({ status: 'ok' });

    await app.stop();
    await app.stop();
    expect(log).toEqual(['start:a', 'start:b', 'stop:b', 'stop:a']);
  });

  it('ошибка start откатывает уже запущенные фичи и не оставляет app запущенным', async () => {
    const log: string[] = [];
    const app = createApp()
      .mount(probe('good'), { log })
      .mount(probe('bad'), { log, failStart: true });

    await expect(app.start()).rejects.toThrow('bad start failed');
    expect(log).toEqual(['start:good', 'start:bad', 'stop:good']);
    await expect(app.health()).resolves.toMatchObject({ status: 'unavailable' });
    await app.stop();
  });

  it('stop ждёт in-flight работу предыдущей фичи; ошибки stop агрегируются, остальные фичи всё равно останавливаются', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const log: string[] = [];
    const app = createApp().mount(probe('a'), { log }).mount(probe('b'), { log, gate });
    await app.start();

    let stopped = false;
    const stopping = app.stop().then(() => {
      stopped = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    expect(log).toEqual(['start:a', 'start:b', 'stop:b']);

    release();
    await stopping;
    expect(log).toEqual(['start:a', 'start:b', 'stop:b', 'stop:a']);

    const failedLog: string[] = [];
    const failing = createApp()
      .mount(probe('f1'), { log: failedLog, failStop: true })
      .mount(probe('f2'), { log: failedLog, failStop: true });
    await failing.start();
    await expect(failing.stop()).rejects.toBeInstanceOf(AggregateError);
    expect(failedLog).toEqual(['start:f1', 'start:f2', 'stop:f2', 'stop:f1']);
  });

  it('health агрегирует худший статус; дубликат фичи и mount после start отклоняются', async () => {
    const log: string[] = [];
    const degraded = probe('degraded');
    const app = createApp()
      .mount(probe('ok'), { log })
      .mount(degraded, { log, healthStatus: 'degraded' });
    await app.start();
    await expect(app.health()).resolves.toMatchObject({
      status: 'degraded',
      checks: { ok: 'ok', degraded: 'degraded' },
    });
    const duplicate = createApp().mount(degraded, { log });
    expect(() => duplicate.mount(degraded, { log })).toThrow(/уже смонтирована/u);
    expect(() => app.mount(probe('late'), { log })).toThrow(/после start/u);
    await app.stop();
  });
});
