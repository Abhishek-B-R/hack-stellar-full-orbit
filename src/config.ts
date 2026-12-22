import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Absolute path of a file relative to the repository root. */
export function rootPath(relative: string): string {
  return fileURLToPath(new URL(`../${relative}`, import.meta.url));
}

// Load `.env` from the repository root as soon as configuration is imported,
// before any module reads `process.env`. Real environment variables win.
if (existsSync(`${ROOT}.env`)) process.loadEnvFile(`${ROOT}.env`);

function port(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`${name} must be a port number, got "${raw}"`);
  }
  return value;
}

/** Local ports of the three demo services. */
export function ports(): { console: number; gateway: number; facilitator: number } {
  return {
    console: port("CONSOLE_PORT", 4020),
    gateway: port("GATEWAY_PORT", 4021),
    facilitator: port("FACILITATOR_PORT", 4022),
  };
}
