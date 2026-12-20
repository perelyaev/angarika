import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Контракт почтового порта в структурной форме.
 *
 * `@angarika/testing` не зависит от `@angarika/mail`: сьют проверяет поведение
 * любого `send(message)`, совместимого по форме с `MailPort`.
 */
export interface MailMessageLike {
  readonly to: string | readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  readonly replyTo?: string;
}

export interface MailPortLike {
  send(message: MailMessageLike): Promise<void>;
}

export interface MailContractHarness {
  readonly mail: MailPortLike;
  /** Доставленные сообщения в порядке отправки; только для тест-адаптеров. */
  received(): readonly MailMessageLike[];
  /** Освободить ресурсы харнесса после сьюта. */
  close?(): Promise<void>;
}

export type MailContractFactory = () => MailContractHarness | Promise<MailContractHarness>;

/**
 * Базовый контракт `MailPort`: отправка не теряет сообщение, порядок
 * последовательных и параллельных вызовов предсказуем.
 *
 * Сьют намеренно не навязывает валидацию адресов: её задаёт транспорт, а порт
 * обещает только доставку либо исключение.
 */
export function describeMailContract(label: string, factory: MailContractFactory): void {
  describe(`MailPort contract: ${label}`, () => {
    let harness: MailContractHarness | undefined;

    beforeEach(async () => {
      harness = await factory();
    });

    afterEach(async () => {
      await harness?.close?.();
      harness = undefined;
    });

    it('доставляет сообщение со строковым получателем', async () => {
      const current = requireHarness(harness);
      await current.mail.send({
        to: 'user@example.com',
        subject: 'Привет',
        text: 'Текст',
      });

      const received = current.received();
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        subject: 'Привет',
        text: 'Текст',
      });
    });

    it('сохраняет массив получателей, html и replyTo', async () => {
      const current = requireHarness(harness);
      await current.mail.send({
        to: ['a@example.com', 'b@example.com'],
        subject: 'Мульти',
        text: 'plain',
        html: '<p>html</p>',
        replyTo: 'reply@example.com',
      });

      const message = current.received()[0];
      expect(message?.html).toBe('<p>html</p>');
      expect(message?.replyTo).toBe('reply@example.com');
      const to = message?.to;
      const recipients = Array.isArray(to) ? [...(to as readonly string[])] : to;
      expect(recipients).toEqual(
        Array.isArray(to) ? ['a@example.com', 'b@example.com'] : 'a@example.com, b@example.com',
      );
    });

    it('последовательные отправки сохраняют порядок', async () => {
      const current = requireHarness(harness);
      for (const subject of ['первое', 'второе', 'третье']) {
        await current.mail.send({ to: 'user@example.com', subject, text: subject });
      }

      expect(current.received().map((message) => message.subject)).toEqual([
        'первое',
        'второе',
        'третье',
      ]);
    });

    it('параллельные отправки не теряются', async () => {
      const current = requireHarness(harness);
      await Promise.all(
        [1, 2, 3, 4].map((index) =>
          current.mail.send({
            to: `user${String(index)}@example.com`,
            subject: `parallel-${String(index)}`,
            text: 'x',
          }),
        ),
      );

      const subjects = current
        .received()
        .map((message) => message.subject)
        .sort();
      expect(subjects).toEqual(['parallel-1', 'parallel-2', 'parallel-3', 'parallel-4']);
    });
  });
}

function requireHarness(harness: MailContractHarness | undefined): MailContractHarness {
  if (harness === undefined) throw new Error('mail harness не создан');
  return harness;
}
