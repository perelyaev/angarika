declare module 'ioredis-mock' {
  export interface RedisMock {
    eval(script: string, ...args: unknown[]): Promise<unknown>;
    disconnect(): void;
  }

  const RedisMock: new () => RedisMock;
  export default RedisMock;
}
