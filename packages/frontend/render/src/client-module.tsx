import * as React from 'react';
import { serializeClientProps } from './client-props.js';

export interface ClientModuleProps {
  /** Id клиентского модуля из `manifest.client.modules[].id`. */
  readonly id: string;
  /** Имя named-экспорта; по умолчанию default. */
  readonly exportName?: string;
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
  exportName,
  props = {},
  fallback = null,
}: ClientModuleProps): React.ReactElement {
  return React.createElement(
    'div',
    {
      'data-client-module': id,
      'data-client-props': JSON.stringify(serializeClientProps(props)),
      ...(exportName === undefined ? {} : { 'data-client-export': exportName }),
      suppressHydrationWarning: true,
    },
    fallback,
  );
}
