import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Tests never touch the network; anything slower than this is a bug.
    testTimeout: 10_000,
  },
});
