declare module 'ioredis-mock' {
  export interface RedisMock {
    eval(script: string, ...args: unknown[]): Promise<unknown>;
    defineCommand(name: string, options: { numberOfKeys: number; lua: string }): void;
    hset(key: string, values: Record<string, string>): Promise<number>;
    zadd(key: string, score: number, member: string): Promise<number>;
    disconnect(): void;
  }

  const RedisMock: new () => RedisMock;
  export default RedisMock;
}
