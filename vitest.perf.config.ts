/**
 * 对话性能计算基准（`npm run perf:chat`）。不进 `npm test`：计时结果随机器负载波动，
 * 不适合做断言门禁，只用来记录基线与各阶段对比（性能方案附录 A）。
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "perf",
    environment: "node",
    include: ["src/**/*.perf.ts"],
    testTimeout: 120_000,
    reporters: ["verbose"],
    silent: false,
  },
});
