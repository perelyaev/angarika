import { SEND_OK, type SendStatus, type SocketLike } from '@angarika/core';
import { createHub } from '@angarika/hub';
import { createMemoryStorage } from '@angarika/db';

/**
 * Бенч hub.broadcast: только hub + LocalBroker, без сети и backpressure.
 *
 * Ограничение (docs/bench-hub.md): сеть и backpressure не измеряются —
 * реальный профиль появится на живом ws-транспорте. Цифры — база для
 * сравнения между своими версиями, не «прод»-гарантия.
 */

class FakeSocket implements SocketLike {
  readonly id: string;
  readonly data = new Map<string, unknown>();
  readonly bufferedAmount = 0;
  sent = 0;

  constructor(id: string) {
    this.id = id;
  }

  send(): SendStatus {
    this.sent += 1;
    return SEND_OK;
  }

  close(): void {
    // Фейковый сокет: закрывать нечего.
  }
  onDrain(): void {
    // Drain в бенче не участвует.
  }
  onMessage(): void {
    // Входящие сообщения не нужны — мерим только рассылку.
  }
  onError(): void {
    // Ошибок нет.
  }
  onClose(): void {
    // Закрытие не эмулируется.
  }
  onDispose(): void {
    // Hub подпишется, но сокет не закрывается за время замера.
  }
}

const COUNTS = [16, 100, 1000];
const SIZES = [
  { label: '100 B', bytes: 100 },
  { label: '10 KB', bytes: 10_000 },
];
const ITERATIONS = 2000;
const WARMUP = 200;

function percentile(sorted: number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

function measure(hub: ReturnType<typeof createHub>, room: string, message: string): number[] {
  const samples: number[] = [];

  for (let index = 0; index < WARMUP; index += 1) {
    hub.broadcast(room, message);
  }

  for (let index = 0; index < ITERATIONS; index += 1) {
    const started = performance.now();
    hub.broadcast(room, message);
    samples.push(performance.now() - started);
  }

  return samples.sort((a, b) => a - b);
}

console.log('| N | msg | p50, µs | p99, µs | ops/s (p50) |');
console.log('| ---: | ---: | ---: | ---: | ---: |');

for (const count of COUNTS) {
  const hub = createHub();
  const sockets: FakeSocket[] = [];

  for (let index = 0; index < count; index += 1) {
    const socket = new FakeSocket(`s${String(index)}`);
    sockets.push(socket);
    hub.join('room', socket);
  }

  for (const size of SIZES) {
    const message = 'x'.repeat(size.bytes);
    const before = sockets.map((socket) => socket.sent);
    const samples = measure(hub, 'room', message);
    const p50 = percentile(samples, 0.5) * 1000;
    const p99 = percentile(samples, 0.99) * 1000;

    console.log(
      `| ${String(count)} | ${size.label} | ${p50.toFixed(1)} | ${p99.toFixed(1)} | ${Math.round(1_000_000 / p50).toLocaleString('en-US')} |`,
    );

    // Инвариант доставки: каждый участник получил каждое сообщение.
    const expected = ITERATIONS + WARMUP;
    for (const [index, socket] of sockets.entries()) {
      const delivered = socket.sent - (before[index] ?? 0);
      if (delivered !== expected) {
        throw new Error(
          `доставка: ${socket.id} получил ${String(delivered)}, ожидалось ${String(expected)}`,
        );
      }
    }
  }
}

// Реалистичный сценарий: hub с history в памяти. Каждый broadcast пишет
// запись в StoragePort, поэтому замер показывает цену персистентной истории.
{
  const storage = createMemoryStorage();
  const hub = createHub({ storage, historyLimit: 100 });
  const sockets: FakeSocket[] = [];

  for (let index = 0; index < 1000; index += 1) {
    const socket = new FakeSocket(`s${String(index)}`);
    sockets.push(socket);
    hub.join('room', socket);
  }

  const message = 'x'.repeat(100);
  const before = sockets.map((socket) => socket.sent);
  const samples = measure(hub, 'room', message);
  const p50 = percentile(samples, 0.5) * 1000;
  const p99 = percentile(samples, 0.99) * 1000;

  console.log(
    `| 1000 + memory history | 100 B | ${p50.toFixed(1)} | ${p99.toFixed(1)} | ${Math.round(1_000_000 / p50).toLocaleString('en-US')} |`,
  );

  const expected = ITERATIONS + WARMUP;
  for (const [index, socket] of sockets.entries()) {
    const delivered = socket.sent - (before[index] ?? 0);
    if (delivered !== expected) {
      throw new Error(
        `history-доставка: ${socket.id} получил ${String(delivered)}, ожидалось ${String(expected)}`,
      );
    }
  }
}
