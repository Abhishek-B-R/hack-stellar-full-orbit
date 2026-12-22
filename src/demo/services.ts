import type { Server } from "node:http";
import { ports, rootPath } from "../config.js";
import { createConsole } from "../console/app.js";
import { bundleConsoleScript } from "../console/bundle.js";
import { createFacilitatorApp } from "../facilitator/app.js";
import { createGatewayApp } from "../gateway/app.js";
import { TESTNET, type NetworkConfig } from "../stellar/network.js";
import { close, listen } from "../util/http.js";
import type { DemoEnvironment } from "./setup.js";

export interface RunningServices {
  readonly consoleUrl: string;
  /** Token for owner actions on the console API. */
  readonly ownerToken: string;
  readonly gatewayUrl: string;
  readonly facilitatorUrl: string;
  stop(): Promise<void>;
}

/** Starts the facilitator, the paid API and the owner console for one demo environment. */
export async function startServices(
  environment: DemoEnvironment,
  network: NetworkConfig = TESTNET,
): Promise<RunningServices> {
  const port = ports();
  const facilitatorUrl = `http://127.0.0.1:${port.facilitator}`;
  const gatewayUrl = `http://127.0.0.1:${port.gateway}`;
  const consoleUrl = `http://127.0.0.1:${port.console}`;
  const { state } = environment;

  const servers: Server[] = [];
  let ownerToken: string;
  try {
    servers.push(
      await listen(
        createFacilitatorApp({ signer: environment.facilitator, network }),
        port.facilitator,
      ),
    );
    servers.push(
      await listen(
        createGatewayApp({
          facilitatorUrl,
          tokenContractId: state.token.contractId,
          tokenCode: state.token.code,
          payTo: {
            "orbit-data": environment.orbitData.publicKey(),
            "ledger-lens": environment.ledgerLens.publicKey(),
          },
          network,
        }),
        port.gateway,
      ),
    );
    const ownerConsole = createConsole({
      account: environment.account,
      owner: environment.owner,
      token: state.token,
      startLedger: state.startLedger,
      payeeNames: {
        [environment.orbitData.publicKey()]: "Orbit Data",
        [environment.ledgerLens.publicKey()]: "Ledger Lens",
      },
      inboxFile: rootPath(`.stipend/inbox-${state.accountId}.json`),
      script: await bundleConsoleScript(),
      network,
    });
    ownerToken = ownerConsole.ownerToken;
    servers.push(await listen(ownerConsole.app, port.console));
  } catch (error) {
    await Promise.all(servers.map(close));
    throw error;
  }

  return {
    consoleUrl,
    ownerToken,
    gatewayUrl,
    facilitatorUrl,
    stop: async () => {
      await Promise.all(servers.map(close));
    },
  };
}
