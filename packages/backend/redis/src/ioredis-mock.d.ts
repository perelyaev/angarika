declare module 'ioredis-mock' {
  export interface RedisMock {
    eval(script: string, ...args: unknown[]): Promise<unknown>;
    defineCommand(name: string, options: { numberOfKeys: number; lua: string }): void;
    disconnect(): void;
  }

  const RedisMock: new () => RedisMock;
  export default RedisMock;
}
