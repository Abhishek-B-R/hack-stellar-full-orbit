/**
 * One command that shows Stipend end to end on Stellar testnet.
 *
 *   npm run demo                    scripted run, then keeps the console open
 *   npm run demo -- --interactive   you approve the agent's request in the console
 *   npm run demo -- --fresh         ignore the saved environment and create a new one
 *   npm run demo -- --exit          stop when the scripted run is done
 */
import { parseArgs } from "node:util";
import { contractUrl, txUrl } from "../src/stellar/network.js";
import { bold, dim, green, heading, red } from "../src/demo/print.js";
import { runScenario } from "../src/demo/scenario.js";
import { startServices } from "../src/demo/services.js";
import { DEMO_POLICY, loadOrProvision } from "../src/demo/setup.js";
import { errorMessage } from "../src/util/errors.js";

const { values: flags } = parseArgs({
  options: {
    interactive: { type: "boolean", default: false },
    fresh: { type: "boolean", default: false },
    exit: { type: "boolean", default: false },
  },
});

async function main(): Promise<void> {
  heading("Stipend demo on Stellar testnet");
  const environment = await loadOrProvision((message) => console.log(`  ${dim(message)}`), {
    fresh: flags.fresh,
  });
  const { state } = environment;
  console.log(
    environment.fresh
      ? `  ${green("created")} a new demo environment`
      : `  reusing the environment in .stipend/demo.json ${dim("(--fresh creates a new one)")}`,
  );
  console.log(`  stipend account  ${bold(state.accountId)}`);
  console.log(`                   ${dim(contractUrl(state.accountId))}`);
  console.log(`  deployed in      ${dim(txUrl(state.transactions.deployAccount))}`);
  console.log(`  agent policy set ${dim(txUrl(state.transactions.setAgent))}`);
  console.log(
    `  policy           up to ${DEMO_POLICY.perCallLimit} per call, ${DEMO_POLICY.periodLimit} per day, ` +
      `${DEMO_POLICY.totalLimit} in total, ${state.token.code} to Orbit Data only`,
  );

  const services = await startServices(environment);
  console.log(`  owner console    ${bold(services.consoleUrl)}`);
  console.log(`  paid API         ${services.gatewayUrl}/v1/catalog`);
  console.log(`  facilitator      ${services.facilitatorUrl}/supported`);

  let failed = false;
  try {
    await runScenario(environment, services, { interactive: flags.interactive });
    heading("Done");
    console.log("  Every payment and owner action above is a testnet transaction you can open.");
  } catch (error) {
    failed = true;
    console.error(`\n${red("The demo stopped early:")} ${errorMessage(error)}`);
  }

  if (flags.exit || failed) {
    await services.stop();
    process.exitCode = failed ? 1 : 0;
    return;
  }
  console.log(`\n  The console stays up at ${bold(services.consoleUrl)}. Press Ctrl+C to stop.`);
  const shutdown = () => {
    void services.stop().then(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

await main();
