import type { MailContractHarness, MailMessageLike, MailPortLike } from './mail-contract.js';

export interface MemoryMailOptions {
  /** Следующий `send` завершится этой ошибкой; сбрасывается после вызова. */
  readonly failOnce?: Error;
}

/**
 * Memory-реализация `MailPort` для тестов и разработки: сообщения хранятся в
 * памяти процесса, сеть не используется.
 */
export class MemoryMail implements MailPortLike, MailContractHarness {
  readonly #messages: MailMessageLike[] = [];
  #failOnce: Error | undefined;

  constructor(options: MemoryMailOptions = {}) {
    this.#failOnce = options.failOnce;
  }

  send(message: MailMessageLike): Promise<void> {
    if (this.#failOnce !== undefined) {
      const error = this.#failOnce;
      this.#failOnce = undefined;
      return Promise.reject(error);
    }
    this.#messages.push(cloneMessage(message));
    return Promise.resolve();
  }

  get mail(): MailPortLike {
    return this;
  }

  received(): readonly MailMessageLike[] {
    return this.#messages.map(cloneMessage);
  }

  failNext(error: Error): void {
    this.#failOnce = error;
  }

  clear(): void {
    this.#messages.length = 0;
  }
}

export function createMemoryMail(options: MemoryMailOptions = {}): MemoryMail {
  return new MemoryMail(options);
}

function cloneMessage(message: MailMessageLike): MailMessageLike {
  const to = message.to;
  return {
    ...message,
    to: Array.isArray(to) ? [...(to as readonly string[])] : to,
  };
}
