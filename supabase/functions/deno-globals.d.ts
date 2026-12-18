// Type declarations for the Supabase Edge Runtime globals, so the functions can be type-checked with tsc
// (npm run typecheck:functions). At runtime these come from Deno / the Supabase Edge Runtime.
declare namespace Deno {
  const env: { get(key: string): string | undefined };
  function serve(handler: (req: Request) => Response | Promise<Response>): unknown;
}
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

// Minimal Node socket types used by _shared/smtp.ts (Deno and the Supabase Edge Runtime provide node:net / node:tls).
declare module 'node:net' {
  interface Socket {
    write(data: string): boolean;
    on(event: 'data', cb: (chunk: { toString(enc?: string): string }) => void): this;
    on(event: 'error', cb: (e: Error) => void): this;
    on(event: 'close', cb: () => void): this;
    once(event: string, cb: (...a: any[]) => void): this;
    setTimeout(ms: number, cb?: () => void): this;
    destroy(): void;
    end(): void;
  }
  function connect(opts: { host: string; port: number }, cb?: () => void): Socket;
}
declare module 'node:tls' {
  import type { Socket } from 'node:net';
  function connect(opts: { host: string; port: number; servername?: string; socket?: Socket; rejectUnauthorized?: boolean }, cb?: () => void): Socket;
}
