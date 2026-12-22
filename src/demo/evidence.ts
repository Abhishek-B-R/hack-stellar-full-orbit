import { readFileSync, writeFileSync } from "node:fs";
import { rootPath } from "../config.js";
import { contractUrl, txUrl } from "../stellar/network.js";
import { PRICING, type DemoEnvironment } from "./setup.js";

export interface EvidenceRow {
  readonly step: string;
  readonly outcome: string;
  readonly txHash: string;
}

const START = "<!-- evidence:start -->";
const END = "<!-- evidence:end -->";

const link = (label: string, url: string) => `[\`${label}\`](${url})`;
const shortHash = (hash: string) => `${hash.slice(0, 8)}...`;

/** The recorded run as Markdown tables: contracts first, then one row per event. */
export function evidenceMarkdown(
  environment: DemoEnvironment,
  rows: readonly EvidenceRow[],
  date: Date,
): string {
  const { shared } = environment.deployment;
  const contracts: [string, string][] = [
    ["Team account (this run)", environment.account.contractId],
    ["Budget policy (shared)", shared.stipend_policy.contractId],
    ["WebAuthn verifier (shared)", shared.webauthn_verifier.contractId],
    ["Ed25519 verifier (shared)", shared.ed25519_verifier.contractId],
    ["USDC (Circle testnet)", environment.token.contractId],
    ["Reflector price oracle", PRICING.oracle],
  ];
  return [
    `Recorded on ${date.toISOString().slice(0, 10)} by \`npm run demo -- --record\`.`,
    "",
    "| Event | What happened | Transaction |",
    "| --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.step} | ${row.outcome} | ${link(shortHash(row.txHash), txUrl(row.txHash))} |`,
    ),
    "",
    "| Contract | ID |",
    "| --- | --- |",
    ...contracts.map(([name, id]) => `| ${name} | ${link(id, contractUrl(id))} |`),
  ].join("\n");
}

/** Replaces the evidence section of the README with `markdown`. */
export function recordInReadme(markdown: string): void {
  const file = rootPath("README.md");
  const readme = readFileSync(file, "utf8");
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start < 0 || end < start) throw new Error("README.md has no evidence section to update");
  writeFileSync(
    file,
    `${readme.slice(0, start + START.length)}\n\n${markdown}\n\n${readme.slice(end)}`,
  );
}
