/**
 * 主题图标渲染开销测量（`npm run perf:theme-icons`）。不进 `npm test`：计时随机器负载波动，
 * 只打印 lucide / themed-none / themed-all 三种写法的对比表（方案 2.10 第 6 点）。
 * 要挂 React 树，所以用 jsdom；只跑 `src/**\/*.perf.tsx`，与对话基准（vitest.perf.config.ts）分开。
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "perf-theme-icons",
    environment: "jsdom",
    include: ["src/**/*.perf.tsx"],
    css: false,
    testTimeout: 300_000,
    reporters: ["verbose"],
    silent: false,
  },
});
