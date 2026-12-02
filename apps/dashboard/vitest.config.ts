import { defineConfig } from "vitest/config";

/** Dashboard unit tests (#93): jsdom for component tests, no network — every test stubs `fetch`. */
export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/test/setup.ts"],
    restoreMocks: true,
  },
});
