/**
 * Словарь сообщений для клиента: код -> текст.
 *
 * Это не логирование. Здесь только то, что уходит в HTTP-ответ и может быть
 * переопределено приложением (например, для i18n или собственных формулировок).
 * Дефолты — часть публичного поведения; createApp({ messages }) мержит
 * частичный override поверх них.
 */
export interface Messages {
  not_found: string;
  method_not_allowed: string;
  internal_error: string;
  validation_error: string;
  async_schema: string;
  middleware_error: string;
  upgrade_forbidden: string;
  invalid_subprotocol: string;
  unauthorized: string;
  forbidden: string;
  invalid_body: string;
  invalid_path: string;
  payload_too_large: string;
}

export const defaultMessages: Messages = {
  not_found: 'Маршрут не найден',
  method_not_allowed: 'Метод не поддерживается для этого маршрута',
  internal_error: 'Внутренняя ошибка',
  validation_error: 'Ошибка валидации',
  async_schema: 'Async-схемы не поддерживаются в декларативном режиме; используйте ctx.validate()',
  middleware_error: 'next() вызван дважды',
  upgrade_forbidden: 'Апгрейд отклонён',
  invalid_subprotocol: 'Клиент не предлагал этот subprotocol',
  unauthorized: 'Требуется аутентификация',
  forbidden: 'Недостаточно прав',
  invalid_body: 'Некорректное тело запроса',
  invalid_path: 'Некорректное кодирование параметра пути',
  payload_too_large: 'Тело запроса слишком велико',
};

/** Частичный override: неизменённые коды остаются дефолтными. */
export type MessagesOverride = Partial<Messages>;
