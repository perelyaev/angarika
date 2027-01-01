import type { AdminErrorCode } from '../index.js';

/** Тексты ошибок Admin API: одинаковые для HTTP и команд. */
export const MESSAGES: Record<AdminErrorCode, string> = {
  invalid_credentials: 'Неверный пароль',
  unauthenticated: 'Требуется вход в админку',
  session_expired: 'Сессия истекла — войдите снова',
  forbidden: 'Недостаточно прав',
  csrf_failed: 'Неверный CSRF-токен',
  origin_failed: 'Источник запроса не разрешён',
  validation_error: 'Проверьте поля',
  invalid_input: 'Некорректный вход',
  conflict: 'Данные уже изменены',
  command_failed: 'Команда не выполнена',
  not_found: 'Не найдено',
  method_not_allowed: 'Метод не поддерживается',
  rate_limited: 'Слишком много попыток — попробуйте позже',
  internal_error: 'Внутренняя ошибка сервера',
};
