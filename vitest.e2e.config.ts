import { defineConfig } from "vitest/config";

export default defineConfig({ test: { include: ["e2e/**/*.e2e.ts"], hookTimeout: 60_000, bail: 1, expect: { poll: { timeout: 8000 } } } });
