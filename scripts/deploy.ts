/**
 * Uploads the stipend-account contract code to testnet, unless the committed
 * build is already live there, and prints where it is.
 *
 *   npm run deploy
 */
import { ensureCode } from "../src/deploy/code.js";
import { txUrl } from "../src/stellar/network.js";

const deployment = await ensureCode();
console.log(`stipend-account code is live on testnet`);
console.log(`  wasm hash  ${deployment.wasmHash}`);
if (deployment.uploadTx) console.log(`  upload tx  ${txUrl(deployment.uploadTx)}`);
