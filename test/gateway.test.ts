import { Keypair } from "@stellar/stellar-sdk";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../src/gateway/sources/reflector.js", async (original) => ({
  ...(await original<typeof import("../src/gateway/sources/reflector.js")>()),
  ReflectorClient: class {
    async symbols() {
      return ["XLM", "BTC"];
    }
  },
}));

const { listen } = await import("../src/util/http.js");
const { createGatewayApp } = await import("../src/gateway/app.js");

describe("gateway", () => {
  const app = createGatewayApp({
    facilitatorUrl: "http://127.0.0.1:1",
    tokenContractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    tokenCode: "USDC",
    payTo: {
      "orbit-data": Keypair.random().publicKey(),
      "ledger-lens": Keypair.random().publicKey(),
    },
  });
  let server: Server;
  let base = "";

  beforeAll(async () => {
    server = await listen(app, 0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
  });

  it("answers an unknown symbol with a 404 before asking for any money", async () => {
    for (const path of [
      "/v1/oracle/price?symbol=NOPE",
      "/v1/research/market-brief?symbols=BTC,NOPE",
    ]) {
      const response = await fetch(base + path);
      expect(response.status, path).toBe(404);
      expect(response.headers.get("payment-required"), path).toBeNull();
    }
  });

  it("rejects malformed input before asking for any money", async () => {
    const response = await fetch(`${base}/v1/oracle/price?symbol=X`);
    expect(response.status).toBe(400);
  });
});
