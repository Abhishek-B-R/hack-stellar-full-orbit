/**
 * Makes sure the contracts of this repository are live on testnet: uploads
 * code that is missing, deploys the shared policy and verifier contracts if
 * needed, and prints where everything is.
 *
 *   npm run deploy                     deploy what is missing
 *   npm run deploy -- --keep-days 30   also pay storage rent that far ahead
 */
import { parseArgs } from "node:util";
import {
  CONTRACTS,
  SHARED_CONTRACTS,
  ensureDeployment,
  keepAlive,
} from "../src/deploy/deployment.js";
import { contractUrl, txUrl } from "../src/stellar/network.js";

const { values: flags } = parseArgs({ options: { "keep-days": { type: "string" } } });
const keepDays = flags["keep-days"] === undefined ? undefined : Number(flags["keep-days"]);
if (keepDays !== undefined && !(keepDays > 0 && keepDays <= 90)) {
  console.error("--keep-days takes a number of days from 1 to 90");
  process.exit(1);
}

const log = (message: string) => console.log(message);
const deployment = await ensureDeployment(undefined, log);
if (keepDays !== undefined) {
  await keepAlive(deployment, { minDays: keepDays, targetDays: keepDays }, undefined, log);
}
console.log("Contract code on testnet");
for (const name of CONTRACTS) {
  const { wasmHash, uploadTx } = deployment.code[name];
  console.log(`  ${name.padEnd(18)} ${wasmHash}`);
  if (uploadTx) console.log(`  ${"".padEnd(18)} ${txUrl(uploadTx)}`);
}
console.log("Shared contracts");
for (const name of SHARED_CONTRACTS) {
  const { contractId } = deployment.shared[name];
  console.log(`  ${name.padEnd(18)} ${contractId}`);
  console.log(`  ${"".padEnd(18)} ${contractUrl(contractId)}`);
}
