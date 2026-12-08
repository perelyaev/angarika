/**
 * Consumer fixture: типизированная обвязка сгенерированного `connectWsChat`
 * под контракт `SubscriptionConnector`.
 *
 * Файл компилируется обычным `tsc --noEmit`: если сигнатура генератора или
 * тип адаптера разойдутся, typecheck упадёт здесь, а не у потребителя.
 */

import type { SubscriptionConnector } from './subscription.js';
import {
  connectWsChat,
  type ChatInbound,
  type ChatOutbound,
  type WebSocketLike,
} from './ws.fixture.js';

export type ChatConnector = SubscriptionConnector<ChatOutbound, ChatInbound>;

export function createChatConnector(factory: (url: string) => WebSocketLike): ChatConnector {
  return (handlers) => connectWsChat('/ws/chat', factory, handlers);
}
