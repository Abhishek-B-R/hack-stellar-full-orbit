/** Small terminal formatting helpers. Colors are dropped when output is not a terminal. */
const useColor = process.stdout.isTTY && process.env.NO_COLOR === undefined;
const wrap = (code: number) => (text: string) =>
  useColor ? `\u001b[${code}m${text}\u001b[0m` : text;

export const bold = wrap(1);
export const dim = wrap(2);
export const red = wrap(31);
export const green = wrap(32);
export const yellow = wrap(33);
export const cyan = wrap(36);

export function heading(text: string): void {
  console.log(`\n${bold(cyan(text))}`);
}

export function step(text: string): void {
  console.log(`  ${cyan(">")} ${text}`);
}
