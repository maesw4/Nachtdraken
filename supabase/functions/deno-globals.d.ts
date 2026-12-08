// Type declarations for the Supabase Edge Runtime globals, so the functions can be type-checked with tsc
// (npm run typecheck:functions). At runtime these come from Deno / the Supabase Edge Runtime.
declare namespace Deno {
  const env: { get(key: string): string | undefined };
  function serve(handler: (req: Request) => Response | Promise<Response>): unknown;
}
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
