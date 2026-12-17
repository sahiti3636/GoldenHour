import { defineConfig } from "vitest/config";

// Root tests cover /contract, /data and /planner only.
// The shadow engine (/engine) has its own package and test command.
export default defineConfig({
  test: {
    include: ["planner/**/*.test.ts"],
    environment: "node",
    passWithNoTests: true,
  },
});
