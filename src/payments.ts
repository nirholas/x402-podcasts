// Dual-rail x402 v2 paywall: USDC on Base (EVM) *and* USDC on Solana (SVM).
//
// Identical in shape across every repo in the x402 Suite. One middleware,
// `paywall(routePrices)`, that:
//
//   1. Answers an unpaid request with `402` and the x402 v2 `PaymentRequired`
//      object, in the `PAYMENT-REQUIRED` header (base64) and as the JSON body.
//      Its `accepts` array holds BOTH rails (CAIP-2 networks), so the client
//      picks whichever wallet it has. The route's input contract and response
//      schema ride along as the Bazaar discovery extension
//      (`extensions.bazaar`), so an agent that has never seen this API can
//      decide whether the purchase is worth it and call it correctly on the
//      retry.
//   2. On a retry carrying `PAYMENT-SIGNATURE`, matches the payload's
//      `accepted` requirement and verifies it with the facilitator, which
//      settles both rails.
//   3. Runs the route, and settles only if it answered below 400: a bad
//      request, a missing record or an upstream outage costs the buyer
//      nothing. The facilitator's settlement (`{ success, transaction,
//      network, payer }`) goes back in `PAYMENT-RESPONSE`.
//
// The protocol layer (headers, CAIP-2 networks, asset addresses, the Solana fee
// payer from the facilitator's `/supported` list, the Bazaar extension) lives
// in `./x402.ts`, built on the official `@x402/*` packages.
//
// If a rail is misconfigured (no payTo) or the facilitator cannot settle it, it
// is omitted from `accepts` and logged, rather than crashing the server.

import type { NextFunction, Request, RequestHandler, Response } from "express";
import * as x402 from "./x402.js";

/** Suite default receive addresses. Override with env to get paid yourself. */
export { DEFAULT_EVM_PAY_TO, DEFAULT_SOLANA_PAY_TO } from "./x402.js";

export interface PaywallOptions {
  /** Human name of this service, used in the 402 `resource.description`. */
  service: string;
  /** Absolute base URL used to build `resource.url`. */
  baseUrl?: string;
  /** Per-route human description shown in the 402 challenge, keyed like `routePrices`. */
  descriptions?: Record<string, string>;
  /**
   * Per-route machine-readable invocation contract, keyed like `routePrices`.
   * Published as the x402 v2 Bazaar extension (`extensions.bazaar`) so an
   * agent that receives the 402 can build a valid request and validate the
   * response without reading any docs. Generated from `openapi.json` — see
   * `src/schemas.ts`.
   */
  schemas?: Record<string, RouteSchema>;
}

/**
 * How to call a paid route, in the shape x402 clients and the x402scan /
 * agentcash discovery crawlers expect (`input` of the Bazaar extension).
 */
export interface RouteInput {
  /** Always `"http"` for these services. */
  type: "http";
  /** HTTP verb, e.g. `"GET"`. */
  method: string;
  /** JSON Schema per query-string parameter. */
  queryParams?: Record<string, unknown>;
  /** JSON Schema per path segment parameter (`/check/:domain` → `domain`). */
  pathParams?: Record<string, unknown>;
  /** Encoding of the request body, when the route takes one. */
  bodyType?: "json";
  /** JSON Schema per top-level request-body field. */
  bodyFields?: Record<string, unknown>;
}

/**
 * The full input/output contract advertised for one paid route. The discovery
 * spec treats the runtime 402 as authoritative, so both halves are derived from
 * `openapi.json` and can never disagree with it.
 */
export interface RouteSchema {
  /** How to build the request. */
  input: RouteInput;
  /** JSON Schema of the `200` body returned once payment settles. */
  output: Record<string, unknown>;
}

/** Payment attached to the request once it is verified. */
export interface PaymentReceipt {
  success: true;
  rail: "evm" | "solana";
  /** CAIP-2 network id, e.g. `eip155:84532` or `solana:EtWT…`. */
  network: string;
  /**
   * Base tx hash or Solana transaction signature. `null` while the route runs:
   * the payment settles only after the route answered below 400, so the hash
   * is in the `PAYMENT-RESPONSE` header, not in a receipt embedded in the body.
   */
  transaction: string | null;
  /** Paying wallet, known from verification. */
  payer: string | null;
  /** Amount charged, in USDC atomic units (6 decimals). */
  amount: string;
  /** USDC contract address (Base) or SPL mint (Solana). */
  asset: string;
  resource: string;
}

/** Read the payment for the current request inside a paid handler. */
export function paymentReceipt(res: Response): PaymentReceipt | null {
  return (res.locals?.x402 as PaymentReceipt | undefined) ?? null;
}

export interface RailInfo {
  rail: "evm" | "solana";
  /** CAIP-2 network id. */
  network: string;
  payTo: string;
  facilitator: string;
}

/**
 * `"GET /products"` → `"$0.002"`. Keys are `<METHOD> <path>`; the path may use
 * `:param` for a single segment, `*` for a single segment, or a trailing `**`
 * for the rest — so `"GET /receipt/:txHash"` prices every receipt lookup.
 */
export type RoutePrices = Record<string, string>;

/**
 * Match a `<METHOD> <path>` route key against a live request.
 * `:param` and `*` each match exactly one segment; `**` matches the remainder.
 */
export function routeMatches(pattern: string, method: string, path: string): boolean {
  const [patternMethod, ...rest] = pattern.trim().split(/\s+/);
  if (patternMethod !== "*" && patternMethod.toUpperCase() !== method.toUpperCase()) return false;
  const want = (rest.join(" ") || "/").split("/").filter(Boolean);
  const got = path.split("/").filter(Boolean);
  for (let i = 0; i < want.length; i++) {
    const segment = want[i];
    if (segment === "**") return true;
    if (i >= got.length) return false;
    if (segment === "*" || segment.startsWith(":")) continue;
    if (segment !== got[i]) return false;
  }
  return want.length === got.length;
}

/**
 * Which rails this process advertises: configured, and (once the facilitator
 * answered) supported by it. Used for the startup banner and the service card.
 */
export function activeRails(): RailInfo[] {
  return x402.rails().map((r) => ({
    rail: r.rail,
    network: r.network,
    payTo: r.payTo,
    facilitator: x402.facilitatorUrl(),
  }));
}

export function usingSuiteDefaultPayTo(): boolean {
  return x402.usingDefaultPayTo();
}

function resourceUrl(req: Request, baseUrl?: string): string {
  if (baseUrl) return `${baseUrl.replace(/\/+$/, "")}${req.path}`;
  const proto = (req.headers["x-forwarded-proto"] as string) ?? req.protocol ?? "http";
  return `${proto}://${req.headers.host ?? "localhost"}${req.path}`;
}

/**
 * Route schema → Bazaar extension. The generated schemas flag required
 * parameters with `"x-required": true`; the extension wants a `required` list.
 */
function discoveryExtension(schema: RouteSchema | undefined): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  const requiredOf = (fields?: Record<string, unknown>) =>
    Object.entries(fields ?? {})
      .filter(([, v]) => (v as Record<string, unknown> | null)?.["x-required"] === true)
      .map(([k]) => k);
  const input: Record<string, unknown> = { ...schema.input };
  const q = requiredOf(schema.input.queryParams);
  const b = requiredOf(schema.input.bodyFields);
  if (q.length) input.queryParamsRequired = q;
  if (b.length) input.bodyFieldsRequired = b;
  return x402.bazaarExtension({ input, output: schema.output });
}

/**
 * Express middleware. Routes absent from `routePrices` stay free.
 *
 *   app.use(paywall({ "GET /products": "$0.002" }, { service: "x402-grocery" }));
 */
export function paywall(routePrices: RoutePrices, opts: PaywallOptions): RequestHandler {
  const descriptions: Record<string, string> = {};
  const extensions: Record<string, Record<string, unknown> | undefined> = {};
  for (const key of Object.keys(routePrices)) {
    descriptions[key] = opts.descriptions?.[key] ?? `${opts.service} — ${key}`;
    // Same contract on every rail — which wallet the buyer uses cannot change
    // what the endpoint takes or returns.
    extensions[key] = discoveryExtension(opts.schemas?.[key]);
  }

  const patterns = Object.keys(routePrices);

  return async function paywallMiddleware(req: Request, res: Response, next: NextFunction) {
    const key = patterns.find((pattern) => routeMatches(pattern, req.method, req.path));
    if (!key) return next(); // free route
    const price = routePrices[key];
    // Let browser clients read the challenge and the receipt.
    res.setHeader("Access-Control-Expose-Headers", x402.X402_CORS.exposeHeaders.join(", "));

    const resource = resourceUrl(req, opts.baseUrl ?? process.env.PUBLIC_BASE_URL);

    let accepts: x402.PaymentRequirements[];
    try {
      accepts = await x402.buildAccepts({ price });
    } catch (err) {
      res.status(502).json({
        error: "facilitator_unreachable",
        message: `could not load the facilitator's supported rails: ${(err as Error).message}`,
      });
      return;
    }

    if (accepts.length === 0) {
      res.status(500).json({
        error: "no_payment_rail",
        message:
          "No payment rail is configured. Set PAY_TO_ADDRESS and/or SOLANA_PAY_TO_ADDRESS, and a FACILITATOR_URL that settles their networks.",
      });
      return;
    }

    const challenge = async (error: string) =>
      x402.sendPaymentRequired(
        res,
        await x402.paymentRequired(
          accepts,
          { url: resource, description: descriptions[key], mimeType: "application/json", serviceName: opts.service },
          error,
          extensions[key],
        ),
      );

    const payment = x402.readPayment(req);
    if (payment.status === "none") return challenge("PAYMENT-SIGNATURE header is required");
    if (payment.status === "invalid") return challenge(payment.error);
    const payload = payment.payload;

    // ---- Pick the requirement matching the rail the client chose ----
    const requirement = x402.matchRequirement(accepts, payload);
    if (!requirement) {
      return challenge(
        `unsupported rail: this endpoint does not accept ${payload.accepted.scheme} on ${payload.accepted.network} for this amount`,
      );
    }

    // ---- Verify ----
    let payer: string | null = null;
    try {
      const verification = await x402.verifyPayment(payload, requirement);
      if (!verification.isValid) {
        return challenge(`payment rejected: ${verification.invalidReason ?? "unknown reason"}`);
      }
      payer = verification.payer ?? null;
    } catch (err) {
      res.status(502).json({
        error: "facilitator_unreachable",
        message: `could not verify payment: ${(err as Error).message}`,
      });
      return;
    }

    // ---- Run the route; settle only if it answered below 400 ----
    const receipt: PaymentReceipt = {
      success: true,
      rail: x402.isSolana(requirement.network) ? "solana" : "evm",
      network: requirement.network,
      transaction: null,
      payer,
      amount: requirement.amount,
      asset: requirement.asset,
      resource,
    };
    // Route handlers read this via `paymentReceipt(res)`.
    res.locals.x402 = receipt;
    x402.settleOnSuccess(res, payload, requirement, {
      onSettled: (s) => {
        receipt.transaction = s.transaction || null;
        receipt.payer = s.payer ?? receipt.payer;
      },
    });
    next();
  };
}

/**
 * Mount the Solana checkout helpers at `/api/x402-checkout`.
 *
 * Phantom can only sign *serialized transactions*, so something has to build the
 * SPL transfer the buyer signs. These two actions do that:
 *
 *   POST /api/x402-checkout?action=prepare  → unsigned tx (base64) for the accept
 *   POST /api/x402-checkout?action=encode   → wraps the signed tx into the payment header
 *
 * EVM clients never need this — they sign EIP-3009 typed data locally.
 *
 * Provided by `@three-ws/x402-payment-modal/server/express`. If that package or
 * its optional `@solana/web3.js` peer is unavailable, the mount is skipped with a
 * log line and the Solana rail simply degrades to "bring your own transaction".
 */
export async function mountSolanaCheckout(app: {
  use: (path: string, handler: RequestHandler) => unknown;
}): Promise<boolean> {
  try {
    // Non-literal specifier: the import stays optional at type-check time too,
    // so the repo compiles even without the (JS-only) package installed.
    const specifier = "@three-ws/x402-payment-modal/server/express";
    const mod = (await import(specifier)) as {
      x402CheckoutRouter: (opts: Record<string, unknown>) => RequestHandler;
    };
    app.use(
      "/api/x402-checkout",
      mod.x402CheckoutRouter({
        rpcUrl: process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
        devnetRpcUrl: process.env.SOLANA_DEVNET_RPC_URL ?? "https://api.devnet.solana.com",
      }),
    );
    return true;
  } catch (err) {
    console.warn(`[x402] Solana checkout helper not mounted: ${(err as Error).message}`);
    return false;
  }
}
