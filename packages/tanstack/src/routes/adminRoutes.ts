/**
 * Admin Route Helpers
 *
 * Pre-built server handler config factories for the Deco admin protocol
 * routes. Sites call these in their `createFileRoute` definitions to avoid
 * repeating the same CORS + handler boilerplate.
 *
 * @example Site's `src/routes/deco/meta.ts`:
 * ```ts
 * import { createFileRoute } from "@tanstack/react-router";
 * import { decoMetaRouteConfig } from "@decocms/tanstack";
 *
 * export const Route = createFileRoute("/deco/meta")(decoMetaRouteConfig());
 * ```
 *
 * ## Why factories and not shared config objects? (dev-HMR footgun)
 *
 * TanStack router-core's `BaseRoute.update()` MUTATES the options object it
 * receives (`Object.assign(this.options, options)` — injecting `id` and
 * `path`). Before 7.10.0 this module exported the configs as module-scope
 * LITERALS (`decoMetaRoute` / `decoRenderRoute` / `decoInvokeRoute`); a site
 * passing one by reference (`createFileRoute("/deco/meta")(decoMetaRoute)`)
 * polluted the shared literal on first execution, and any dev-server HMR
 * partial re-execution then re-ran the route file against the still-cached,
 * now-polluted literal — the route constructor threw
 * `Route cannot have both an 'id' and a 'path' option` and every route 500ed
 * until the dev server restarted. The factories hand each `createFileRoute`
 * call its own fresh object, so the mutation is harmless. The base configs
 * below are module-private and deliberately NOT exported.
 */
import { withTracing } from "@decocms/blocks/middleware/observability";

// The admin protocol handlers are SERVER-ONLY. Importing @decocms/blocks-admin
// at module scope would drag the whole admin graph (admin protocol, preview
// shell, invoke handlers, ~28 KB) into the CLIENT bundle: this module is
// reached from the root barrel that every site imports `createDecoRouter` and
// the `deco*RouteConfig` factories from, and — living inside node_modules — it
// is not processed by TanStack Start's server-code stripper, so a static import
// survives client-side tree-shaking.
//
// The `import.meta.env.SSR` guard is the key: Vite constant-folds it to `false`
// in the CLIENT build, making the `import()` below statically unreachable, so
// Rollup dead-code-eliminates it and blocks-admin never ships to the browser —
// not even as an unused lazy chunk. In the SSR build the guard is `true`, the
// module resolves once, and it is cached for the process lifetime.
type AdminModule = typeof import("@decocms/blocks-admin");
let adminModPromise: Promise<AdminModule> | undefined;
const loadAdmin = (): Promise<AdminModule> => {
  if (!import.meta.env.SSR) {
    throw new Error("Deco admin protocol handlers are server-only");
  }
  return (adminModPromise ??= import("@decocms/blocks-admin"));
};

function invokeAttrs(request: Request): Record<string, string | boolean> {
  const url = new URL(request.url);
  const invokeKey = url.pathname.split("/deco/invoke/")[1] ?? "";
  return {
    "invoke.key": invokeKey || "(batch)",
    "invoke.batch": invokeKey === "",
  };
}

function renderAttrs(request: Request): Record<string, string> {
  const url = new URL(request.url);
  const pathComponent = url.pathname.split("/deco/render/")[1] ?? "";
  return { "cms.component": pathComponent || "(page)" };
}

type HandlerFn = (ctx: { request: Request }) => Promise<Response> | Response;

function withCors(handler: HandlerFn): HandlerFn {
  return async (ctx) => {
    const response = await handler(ctx);
    const { corsHeaders } = await loadAdmin();
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(corsHeaders(ctx.request))) {
      headers.set(k, v);
    }
    return new Response(response.body, {
      status: response.status,
      headers,
    });
  };
}

async function optionsHandler(ctx: { request: Request }): Promise<Response> {
  const { corsHeaders } = await loadAdmin();
  return new Response(null, {
    status: 204,
    headers: corsHeaders(ctx.request),
  });
}

// ---------------------------------------------------------------------------
// Base configs — module-PRIVATE. Never export these: router-core's update()
// mutates whatever object createFileRoute is handed (injects id/path), so a
// shared exported literal bricks dev HMR (see module doc above). Sites get
// fresh copies via the *RouteConfig() factories below.
// ---------------------------------------------------------------------------

/** Base config for `/deco/meta` — serves JSON Schema + manifest. */
const decoMetaRoute = {
  server: {
    handlers: {
      GET: withCors(({ request }) =>
        withTracing("deco.admin.meta", async () => {
          const { handleMeta } = await loadAdmin();
          return handleMeta(request);
        }),
      ),
      OPTIONS: optionsHandler,
    },
  },
};

/** Base config for `/deco/render` — section/page preview in iframe. */
const decoRenderRoute = {
  server: {
    handlers: {
      GET: withCors(({ request }) =>
        withTracing(
          "deco.admin.render",
          async () => {
            const { handleRender } = await loadAdmin();
            return handleRender(request);
          },
          renderAttrs(request),
        ),
      ),
      POST: withCors(({ request }) =>
        withTracing(
          "deco.admin.render",
          async () => {
            const { handleRender } = await loadAdmin();
            return handleRender(request);
          },
          renderAttrs(request),
        ),
      ),
      OPTIONS: optionsHandler,
    },
  },
};

/** Base config for `/deco/invoke/$` — loader/action execution. */
const decoInvokeRoute = {
  server: {
    handlers: {
      GET: withCors(({ request }) =>
        withTracing(
          "deco.admin.invoke",
          async () => {
            const { handleInvoke } = await loadAdmin();
            return handleInvoke(request);
          },
          invokeAttrs(request),
        ),
      ),
      POST: withCors(({ request }) =>
        withTracing(
          "deco.admin.invoke",
          async () => {
            const { handleInvoke } = await loadAdmin();
            return handleInvoke(request);
          },
          invokeAttrs(request),
        ),
      ),
      OPTIONS: optionsHandler,
    },
  },
};

// ---------------------------------------------------------------------------
// Factories — dev-HMR-safe route configs (fresh object per call)
// ---------------------------------------------------------------------------
// Mirrors the `cmsRouteConfig()` / `cmsHomeRouteConfig()` convention in
// cmsRoute.ts: a function returning a fresh options object, so router-core's
// mutating `update()` can never pollute shared module state across HMR
// re-executions.

/**
 * Returns a fresh route config for `/deco/meta` — serves JSON Schema + manifest.
 * Use as `createFileRoute("/deco/meta")(decoMetaRouteConfig())`.
 */
export const decoMetaRouteConfig = () => ({ ...decoMetaRoute });

/**
 * Returns a fresh route config for `/deco/render` — section/page preview in iframe.
 * Use as `createFileRoute("/deco/render")(decoRenderRouteConfig())`.
 */
export const decoRenderRouteConfig = () => ({ ...decoRenderRoute });

/**
 * Returns a fresh route config for `/deco/invoke/$` — loader/action execution.
 * Use as `createFileRoute("/deco/invoke/$")(decoInvokeRouteConfig())`.
 */
export const decoInvokeRouteConfig = () => ({ ...decoInvokeRoute });
