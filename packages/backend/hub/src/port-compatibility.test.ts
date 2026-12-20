import { describe, expect, it, expectTypeOf } from 'vitest';
import {
  SEND_BACKPRESSURED as CORE_BACKPRESSURED,
  SEND_CLOSED as CORE_CLOSED,
  SEND_OK as CORE_OK,
  type LoggerPort as CoreLoggerPort,
  type SendStatus as CoreSendStatus,
  type SocketLike as CoreSocketLike,
} from '@angarika/core';
import {
  SEND_BACKPRESSURED,
  SEND_CLOSED,
  SEND_OK,
  type LoggerPort,
  type SendStatus,
  type SocketLike,
} from './port.js';

describe('структурные типы hub и контракт ядра', () => {
  it('SocketLike, SendStatus и LoggerPort совместимы без runtime-зависимости', () => {
    expect(SEND_OK).toBe(CORE_OK);
    expect(SEND_BACKPRESSURED).toBe(CORE_BACKPRESSURED);
    expect(SEND_CLOSED).toBe(CORE_CLOSED);
    expectTypeOf<SocketLike>().toEqualTypeOf<CoreSocketLike>();
    expectTypeOf<SendStatus>().toEqualTypeOf<CoreSendStatus>();
    expectTypeOf<LoggerPort>().toEqualTypeOf<CoreLoggerPort>();
  });
});
