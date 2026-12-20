import type {
  FeatureHealth,
  FeatureHealthStatus,
  FeatureInstance,
  FeatureMigration,
} from './feature.js';

interface MountedFeature {
  readonly name: string;
  readonly source: object;
  readonly instance: FeatureInstance;
  started: boolean;
}

const HEALTH_RANK: Record<FeatureHealthStatus, number> = {
  ok: 0,
  degraded: 1,
  unavailable: 2,
};

/**
 * Внутренний lifecycle-хост смонтированных фич.
 *
 * App отвечает за регистрацию маршрутов и HTTP-пайплайн, а FeatureHost — за
 * порядок start/stop, откат частичного start, health-агрегат и декларации
 * миграций. Публичный API App не меняется.
 */
export class FeatureHost {
  readonly #features: MountedFeature[] = [];
  #started = false;
  #startPromise: Promise<void> | undefined;
  #stopPromise: Promise<void> | undefined;

  get started(): boolean {
    return this.#started;
  }

  get starting(): boolean {
    return this.#startPromise !== undefined;
  }

  has(source: object): boolean {
    return this.#features.some((entry) => entry.source === source);
  }

  add(name: string, source: object, instance: FeatureInstance): void {
    this.#features.push({ name, source, instance, started: false });
  }

  /** Запускает фичи в порядке монтирования; идемпотентно. */
  async start(): Promise<void> {
    if (this.#started) return;
    if (this.#startPromise !== undefined) return this.#startPromise;
    if (this.#stopPromise !== undefined) await this.#stopPromise;

    const starting = this.#startFeatures();
    this.#startPromise = starting;
    try {
      await starting;
    } finally {
      if (this.#startPromise === starting) this.#startPromise = undefined;
    }
  }

  async #startFeatures(): Promise<void> {
    const startedNow: MountedFeature[] = [];
    try {
      for (const feature of this.#features) {
        if (feature.started) continue;
        await feature.instance.start?.();
        feature.started = true;
        startedNow.push(feature);
      }
      this.#started = true;
    } catch (error) {
      for (let index = startedNow.length - 1; index >= 0; index -= 1) {
        const feature = startedNow[index];
        if (feature === undefined) continue;
        try {
          await feature.instance.stop?.();
        } catch {
          // Ошибка rollback не должна скрывать исходную ошибку start.
        } finally {
          feature.started = false;
        }
      }
      throw error;
    }
  }

  /** Останавливает фичи в обратном порядке; идемпотентно. */
  async stop(): Promise<void> {
    if (this.#stopPromise !== undefined) return this.#stopPromise;
    if (this.#startPromise !== undefined) {
      try {
        await this.#startPromise;
      } catch {
        // start уже откатил запущенные фичи.
      }
    }

    const stopping = this.#stopFeatures();
    this.#stopPromise = stopping;
    try {
      await stopping;
    } finally {
      if (this.#stopPromise === stopping) this.#stopPromise = undefined;
    }
  }

  async #stopFeatures(): Promise<void> {
    const errors: unknown[] = [];
    for (let index = this.#features.length - 1; index >= 0; index -= 1) {
      const feature = this.#features[index];
      if (!feature?.started) continue;
      try {
        await feature.instance.stop?.();
      } catch (error) {
        errors.push(error);
      } finally {
        feature.started = false;
      }
    }
    this.#started = false;
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'App: ошибка остановки фич');
  }

  /** Диагностический агрегат health() фич; ядро не публикует его само. */
  async health(): Promise<FeatureHealth> {
    const checks: Record<string, FeatureHealthStatus> = {};
    const reports: Record<string, FeatureHealth> = {};
    let status: FeatureHealthStatus = 'ok';

    for (const feature of this.#features) {
      let health: FeatureHealth;
      if (!feature.started) {
        health = { status: 'unavailable' };
      } else if (feature.instance.health === undefined) {
        health = { status: 'ok' };
      } else {
        try {
          health = await feature.instance.health();
        } catch {
          health = { status: 'unavailable' };
        }
      }
      checks[feature.name] = health.status;
      reports[feature.name] = health;
      if (HEALTH_RANK[health.status] > HEALTH_RANK[status]) status = health.status;
    }
    return { status, checks, details: { features: reports } };
  }

  /** Декларации миграций смонтированных фич; SQL исполняет хост. */
  migrations(): readonly FeatureMigration[] {
    return this.#features.flatMap((feature) => feature.instance.migrations ?? []);
  }
}
