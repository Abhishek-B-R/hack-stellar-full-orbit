/**
 * One command that shows Stipend end to end on Stellar testnet.
 *
 *   npm run demo                    scripted run, then keeps the console open
 *   npm run demo -- --interactive   you approve the agent's request with your own passkey
 *   npm run demo -- --exit          stop when the scripted run is done
 *   npm run demo -- --record        also write the run's transactions into README.md
 *
 * Every run creates a new team on testnet and reproduces every event of the
 * README's evidence table with new transactions.
 */
import { parseArgs } from "node:util";
import { ports } from "../src/config.js";
import { evidenceMarkdown, recordInReadme } from "../src/demo/evidence.js";
import { bold, dim, green, heading, red } from "../src/demo/print.js";
import { runScenario } from "../src/demo/scenario.js";
import { consoleOrigin, startServices } from "../src/demo/services.js";
import { DEMO_BUDGET, STATE_FILE, provision } from "../src/demo/setup.js";
import { contractUrl, txUrl } from "../src/stellar/network.js";
import { errorMessage } from "../src/util/errors.js";
import { requireFreePorts } from "../src/util/http.js";

const { values: flags } = parseArgs({
  options: {
    interactive: { type: "boolean", default: false },
    exit: { type: "boolean", default: false },
    record: { type: "boolean", default: false },
  },
});

async function main(): Promise<void> {
  const startedAt = Date.now();
  heading("Stipend: expense control for a team's AI agents, on Stellar testnet");
  console.log(
    `  ${dim("A full run takes about three to four minutes. Setup comes first (about a minute), then eight scripted steps.")}`,
  );
  await requireFreePorts(Object.values(ports()));
  const environment = await provision(consoleOrigin(), (message) =>
    console.log(`  ${dim(message)}`),
  );
  const { account, research } = environment;
  console.log(`  ${green("team account")}     ${bold(account.contractId)}`);
  console.log(`                   ${dim(contractUrl(account.contractId))}`);
  console.log(`  deployed in      ${dim(txUrl(environment.deployTx))}`);
  console.log(`  budget created   ${dim(txUrl(research.createdTx))}`);
  console.log(
    `  ${research.label}   $${DEMO_BUDGET.monthlyUsd} a month, $${DEMO_BUDGET.perCallUsd} per call, pays Orbit Data only`,
  );

  const services = await startServices(environment, {
    enroll: flags.interactive || !flags.exit,
  });
  console.log(`  team console     ${bold(services.consoleUrl)}`);
  console.log(`  paid API         ${services.gatewayUrl}/v1/catalog`);
  console.log(`  facilitator      ${services.facilitatorUrl}/supported`);

  let failed = false;
  try {
    const evidence = await runScenario(environment, services, { interactive: flags.interactive });
    heading("Audit trail of this run");
    for (const row of evidence) {
      console.log(`  ${row.step.padEnd(22)} ${dim(txUrl(row.txHash))}`);
    }
    if (flags.record) {
      recordInReadme(evidenceMarkdown(environment, evidence, new Date()));
      console.log(`\n  ${green("recorded")} in README.md`);
    }
  } catch (error) {
    failed = true;
    console.error(`\n${red("The demo stopped early:")} ${errorMessage(error)}`);
  }

  const seconds = Math.round((Date.now() - startedAt) / 1_000);
  if (!failed)
    console.log(`\n  ${dim(`Finished in ${Math.floor(seconds / 60)}m ${seconds % 60}s.`)}`);
  if (flags.exit || failed) {
    await services.stop();
    process.exitCode = failed ? 1 : 0;
    return;
  }
  console.log(`\n  The console stays up at ${bold(services.consoleUrl)}. Press Ctrl+C to stop.`);
  if (services.setupUrl) {
    console.log("  To act as the lead, open this link and set up a passkey (it works once):");
    console.log(`  ${services.setupUrl}`);
  }
  console.log(`  ${dim(`Agent credentials for your own MCP client are in ${STATE_FILE}.`)}`);
  const shutdown = () => {
    void services.stop().then(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

try {
  await main();
} catch (error) {
  console.error(`\n${red("The demo could not start:")} ${errorMessage(error)}`);
  console.error(
    "  Nothing was lost. Stellar testnet or Friendbot may be slow or resetting: wait a minute and run it again.",
  );
  process.exitCode = 1;
}
