import type { Server } from "node:http";
import { ports, rootPath } from "../config.js";
import { createConsole } from "../console/app.js";
import { bundleConsoleScript } from "../console/bundle.js";
import { createFacilitatorApp } from "../facilitator/app.js";
import { createGatewayApp } from "../gateway/app.js";
import { TESTNET, type NetworkConfig } from "../stellar/network.js";
import { LEAD_RULE_ID } from "../stipend/account.js";
import { passkeySignerScVal } from "../stipend/passkey.js";
import { close, listen, listenOnLocalhost } from "../util/http.js";
import { PRICING, createdRuleId, leadContext, type DemoEnvironment } from "./setup.js";

export interface RunningServices {
  readonly consoleUrl: string;
  /** Token the lead endpoints of the console API require. */
  readonly consoleToken: string;
  /** Link that lets one browser make its passkey a lead. Undefined when that is switched off. */
  readonly setupUrl: string | undefined;
  readonly gatewayUrl: string;
  readonly facilitatorUrl: string;
  stop(): Promise<void>;
}

/** The console is addressed as `localhost`: browsers refuse passkeys on bare IP addresses. */
export const consoleOrigin = () => `http://localhost:${ports().console}`;

/** Starts the facilitator, the paid API and the team console for one demo environment. */
export async function startServices(
  environment: DemoEnvironment,
  options: {
    /** Whether a browser may set up a passkey. Pointless in a run nobody watches. */
    readonly enroll: boolean;
  },
  network: NetworkConfig = TESTNET,
): Promise<RunningServices> {
  const port = ports();
  const facilitatorUrl = `http://127.0.0.1:${port.facilitator}`;
  const gatewayUrl = `http://127.0.0.1:${port.gateway}`;
  const consoleUrl = consoleOrigin();
  const { account, token, lead } = environment;

  const servers: Server[] = [];
  let consoleToken: string;
  let setupUrl: string | undefined;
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
          tokenContractId: token.contractId,
          tokenCode: token.code,
          payTo: {
            "orbit-data": environment.orbitData.publicKey(),
            "ledger-lens": environment.ledgerLens.publicKey(),
          },
          network,
        }),
        port.gateway,
      ),
    );
    const teamConsole = createConsole({
      account,
      feePayer: environment.feePayer,
      leads: [{ credentialId: lead.credentialId, publicKey: lead.publicKey, ruleId: LEAD_RULE_ID }],
      // The run's own passkey vouches for the one in your browser. It is held
      // by the demo process, not by the console.
      ...(options.enroll
        ? {
            enrollLead: async ({ publicKey }: { publicKey: Uint8Array }) => {
              const signer = passkeySignerScVal(account.contracts.webauthnVerifierId, publicKey);
              const call = account.addLeadCall(signer, "browser passkey");
              return createdRuleId(await account.submit(call, leadContext(environment)));
            },
          }
        : {}),
      token,
      pricing: PRICING,
      startLedger: environment.startLedger,
      vendors: {
        [environment.orbitData.publicKey()]: "Orbit Data",
        [environment.ledgerLens.publicKey()]: "Ledger Lens",
      },
      inboxFile: rootPath(`.stipend/inbox-${account.contractId}.json`),
      script: await bundleConsoleScript(),
      network,
    });
    consoleToken = teamConsole.consoleToken;
    // In the fragment, which browsers never send to any server.
    if (options.enroll) setupUrl = `${consoleUrl}/#setup=${teamConsole.setupCode}`;
    servers.push(...(await listenOnLocalhost(teamConsole.app, port.console)));
  } catch (error) {
    await Promise.all(servers.map(close));
    throw error;
  }

  return {
    consoleUrl,
    consoleToken,
    setupUrl,
    gatewayUrl,
    facilitatorUrl,
    stop: async () => {
      await Promise.all(servers.map(close));
    },
  };
}
