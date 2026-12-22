import express, { type Express } from "express";
import { z } from "zod";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { TESTNET, type NetworkConfig } from "../stellar/network.js";
import { toUnits } from "../stipend/units.js";
import { HttpError, errorHandler, route } from "../util/http.js";
import { createTools, type Vendor } from "./tools.js";

export interface GatewayOptions {
  /** Base URL of the x402 facilitator that verifies and settles payments. */
  readonly facilitatorUrl: string;
  /** Contract address of the stablecoin all prices are quoted in. */
  readonly tokenContractId: string;
  readonly tokenCode: string;
  /** Account that receives payment for each vendor's tools. */
  readonly payTo: Readonly<Record<Vendor, string>>;
  readonly network?: NetworkConfig;
}

/** One entry of the free tool catalog that agents use for discovery. */
export interface CatalogEntry {
  readonly name: string;
  readonly description: string;
  readonly vendor: Vendor;
  readonly method: "GET";
  readonly path: string;
  readonly price: {
    readonly amount: string;
    readonly asset: string;
    readonly assetContract: string;
  };
  readonly payTo: string;
  /** JSON Schema of the query parameters. */
  readonly inputSchema: unknown;
}

export interface Catalog {
  readonly network: string;
  readonly tools: CatalogEntry[];
}

/** How long a client has to submit a payment after receiving the invoice. */
const PAYMENT_TIMEOUT_SECONDS = 60;

/**
 * A paid API: every tool is a GET endpoint protected by the x402 `exact`
 * scheme. An unpaid request gets `402 Payment Required` with the price; a
 * request carrying a valid payment is served and then settled on chain.
 */
export function createGatewayApp(options: GatewayOptions): Express {
  const network = options.network ?? TESTNET;
  const tools = createTools(network);

  const resourceServer = new x402ResourceServer(
    new HTTPFacilitatorClient({ url: options.facilitatorUrl }),
  ).register(network.caip2, new ExactStellarScheme());

  const routes = Object.fromEntries(
    tools.map((tool) => [
      `GET ${tool.path}`,
      {
        accepts: {
          scheme: "exact",
          network: network.caip2,
          payTo: options.payTo[tool.vendor],
          price: { asset: options.tokenContractId, amount: toUnits(tool.price).toString() },
          maxTimeoutSeconds: PAYMENT_TIMEOUT_SECONDS,
        },
        description: tool.description,
        mimeType: "application/json",
      },
    ]),
  );

  const catalog: Catalog = {
    network: network.caip2,
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      vendor: tool.vendor,
      method: "GET",
      path: tool.path,
      price: {
        amount: tool.price,
        asset: options.tokenCode,
        assetContract: options.tokenContractId,
      },
      payTo: options.payTo[tool.vendor],
      inputSchema: z.toJSONSchema(tool.input, { io: "input" }),
    })),
  };

  const app = express();
  app.disable("x-powered-by");

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // Discovery is free: an agent has to be able to see prices before it pays.
  app.get("/v1/catalog", (_req, res) => {
    res.json(catalog);
  });

  // Reject malformed input before asking for money, so nobody pays for a 400.
  for (const tool of tools) {
    app.get(tool.path, (req, res, next) => {
      const parsed = tool.input.safeParse(req.query);
      if (!parsed.success) {
        next(new HttpError(400, z.prettifyError(parsed.error), "invalid_input"));
        return;
      }
      res.locals.toolInput = parsed.data;
      // A request the paid call would answer with an error is refused here, unpaid.
      (tool.check?.(parsed.data) ?? Promise.resolve()).then(() => next(), next);
    });
  }

  app.use(paymentMiddleware(routes, resourceServer));

  for (const tool of tools) {
    app.get(
      tool.path,
      route(async (_req, res) => {
        res.json({ tool: tool.name, result: await tool.run(res.locals.toolInput) });
      }),
    );
  }

  app.use(errorHandler("gateway"));
  return app;
}
