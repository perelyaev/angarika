/**
 * Порт отправки почты: контракт для приложения, без транспорта.
 *
 * `from` намеренно нет в сообщении: почтовая идентичность принадлежит
 * учётным данным релея, а не каждому вызову. Заголовок From и envelope-from
 * задаёт реализация порта — это же требование DMARC-выравнивания.
 */
export interface MailMessage {
  to: string | readonly string[];
  subject: string;
  text: string;
  html?: string;
  /** Адрес для ответа (Reply-To); по умолчанию — from транспорта. */
  replyTo?: string;
}

export interface MailPort {
  /** I/O-операция: ошибки транспорта — исключения, не Result. */
  send(message: MailMessage): Promise<void>;
}
