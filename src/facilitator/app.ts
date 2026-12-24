import express, { type Express } from "express";
import { z } from "zod";
import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import type { Keypair } from "@stellar/stellar-sdk";
import { TESTNET, type NetworkConfig } from "../stellar/network.js";
import { HttpError, errorHandler, route } from "../util/http.js";

/**
 * Highest fee, in stroops, this facilitator will sponsor for one settlement.
 *
 * The x402 default is 50,000. On testnet on 2026-12-22 storage rent was priced
 * so high that even a payment from a plain keypair account simulated at about
 * 58,000 stroops, and one from a team account at about 70,000. The hosted
 * facilitator at x402.org keeps the default and refused both. By 2026-12-24
 * rent had fallen and a team account payment cost about 14,000 stroops, but
 * rent moves, and a demo that stops settling when it rises is no demo. The
 * ceiling still bounds what a malicious payload can cost.
 */
export const DEFAULT_MAX_FEE_STROOPS = 500_000;

export interface FacilitatorOptions {
  /** Account that submits settlement transactions and pays their fees. */
  readonly signer: Keypair;
  readonly network?: NetworkConfig;
  readonly maxFeeStroops?: number;
}

const requestSchema = z.object({
  paymentPayload: z
    .object({ x402Version: z.literal(2), payload: z.record(z.string(), z.unknown()) })
    .passthrough(),
  paymentRequirements: z.object({ scheme: z.string(), network: z.string() }).passthrough(),
});

/**
 * An x402 facilitator for Stellar: verifies `exact` payment payloads and
 * settles them on chain, paying the network fee so that payers need no XLM.
 *
 * All protocol logic is the unmodified `@x402/stellar` facilitator scheme;
 * this module only puts the standard HTTP interface in front of it.
 */
export function createFacilitatorApp(options: FacilitatorOptions): Express {
  const network = options.network ?? TESTNET;
  const scheme = new ExactStellarScheme(
    [createEd25519Signer(options.signer.secret(), network.caip2)],
    {
      rpcConfig: { url: network.rpcUrl, horizonUrl: network.horizonUrl },
      maxTransactionFeeStroops: options.maxFeeStroops ?? DEFAULT_MAX_FEE_STROOPS,
    },
  );
  const facilitator = new x402Facilitator().register(network.caip2, scheme);

  // Settlements share one fee account and therefore one sequence number.
  // Running them one after another avoids sequence collisions.
  let settleQueue: Promise<unknown> = Promise.resolve();
  const settleInOrder = <T>(task: () => Promise<T>): Promise<T> => {
    const result = settleQueue.then(task, task);
    settleQueue = result.catch(() => undefined);
    return result;
  };

  const parse = (body: unknown) => {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) throw new HttpError(400, "malformed facilitator request", "bad_request");
    return {
      payload: parsed.data.paymentPayload as unknown as PaymentPayload,
      requirements: parsed.data.paymentRequirements as unknown as PaymentRequirements,
    };
  };

  const app = express();
  app.use(express.json({ limit: "256kb" }));

  app.get("/supported", (_req, res) => {
    res.json(facilitator.getSupported());
  });

  app.post(
    "/verify",
    route(async (req, res) => {
      const { payload, requirements } = parse(req.body);
      res.json(await facilitator.verify(payload, requirements));
    }),
  );

  app.post(
    "/settle",
    route(async (req, res) => {
      const { payload, requirements } = parse(req.body);
      res.json(await settleInOrder(() => facilitator.settle(payload, requirements)));
    }),
  );

  app.use(errorHandler("facilitator"));
  return app;
}
