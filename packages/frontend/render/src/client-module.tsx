import * as React from 'react';

export interface ClientModuleProps {
  /** Id клиентского модуля из `manifest.client.modules[].id`. */
  readonly id: string;
  /** Пропсы, сериализуемые в JSON. */
  readonly props?: Record<string, unknown>;
  /** Серверный fallback до монтирования. */
  readonly fallback?: React.ReactNode;
}

/**
 * Серверный placeholder клиентского модуля.
 *
 * Разметка совпадает с тем, что ищет `mountClientModules`: id и props в
 * data-атрибутах. Серверный React не исполняет клиентский компонент, поэтому
 * до монтирования показывается `fallback`.
 */
export function ClientModule({
  id,
  props = {},
  fallback = null,
}: ClientModuleProps): React.ReactElement {
  return React.createElement(
    'div',
    {
      'data-client-module': id,
      'data-client-props': JSON.stringify(props),
      suppressHydrationWarning: true,
    },
    fallback,
  );
}
