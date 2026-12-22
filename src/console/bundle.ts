import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * Bundles the console UI (`web/main.tsx`) into one browser script, in memory.
 * Done at startup so that running the demo needs no separate build step.
 */
export async function bundleConsoleScript(): Promise<string> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../../web/main.tsx", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    minify: true,
    jsx: "automatic",
    jsxImportSource: "preact",
    loader: { ".css": "text" },
    logLevel: "silent",
  });
  const output = result.outputFiles[0];
  if (!output) throw new Error("bundling the console UI produced no output");
  return output.text;
}
