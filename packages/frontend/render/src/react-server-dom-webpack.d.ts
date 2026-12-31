declare module 'react-server-dom-webpack/client' {
  import type { ReactNode } from 'react';

  export interface ServerConsumerManifest {
    readonly moduleMap: Record<string, unknown>;
    readonly serverModuleMap: Record<string, unknown>;
    readonly moduleLoading: Record<string, unknown>;
  }

  export function createFromReadableStream(
    stream: ReadableStream<Uint8Array>,
    options: { readonly serverConsumerManifest: ServerConsumerManifest },
  ): Promise<ReactNode>;
}

declare module 'react-server-dom-webpack/client.browser' {
  import type { ReactNode } from 'react';

  export function createFromFetch(promise: Promise<Response>): Promise<ReactNode>;
}
