import { describe, expect, it } from 'vitest';
import { createLocalBroker } from './broker.js';

describe('LocalBroker', () => {
  it('publish доставляет подписчикам канала', () => {
    const broker = createLocalBroker();
    const received: string[] = [];

    broker.subscribe('room:1', (message) => received.push(message));
    broker.publish('room:1', 'a');
    broker.publish('room:1', 'b');

    expect(received).toEqual(['a', 'b']);
  });

  it('отписка прекращает доставку, чужие каналы не задеваются', () => {
    const broker = createLocalBroker();
    const first: string[] = [];
    const second: string[] = [];

    const unsubscribe = broker.subscribe('room:1', (message) => first.push(message));
    broker.subscribe('room:2', (message) => second.push(message));

    broker.publish('room:1', 'x');
    unsubscribe();
    broker.publish('room:1', 'y');
    broker.publish('room:2', 'z');

    expect(first).toEqual(['x']);
    expect(second).toEqual(['z']);
  });

  it('отписка во время доставки не ломает обход', () => {
    const broker = createLocalBroker();
    const received: string[] = [];

    const unsubscribe = broker.subscribe('c', (message) => {
      received.push(`first:${message}`);
      unsubscribe();
    });
    broker.subscribe('c', (message) => received.push(`second:${message}`));

    broker.publish('c', 'x');
    broker.publish('c', 'y');

    expect(received).toEqual(['first:x', 'second:x', 'second:y']);
  });
});
