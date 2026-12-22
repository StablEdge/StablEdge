/**
 * Vitest 单一入口：两个 project 分别承载纯逻辑单测与组件测试。
 *
 * - `node`：`*.test.ts` + office worker 单测，`environment: "node"`，启动开销最小。
 * - `dom`：`*.test.tsx` 组件测试，必须是 `jsdom`，并加载
 *   [src/test/setup.ts](./src/test/setup.ts) 注入 RTL / jest-dom 与浏览器 API polyfill。
 *
 * 为什么合成一个配置：组件测试原先挂在独立的 `vitest.component.config.ts` 上、且
 * 没进 `check:all`，结果 24 个 `.test.tsx` 长期不跑也没人发现，断言全都和组件漂移
 * 了。现在 `npm test` 一条命令覆盖两类，门禁不会再漏掉组件测试。
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          globals: true,
          environment: "node",
          include: [
            "src/**/*.test.ts",
            "office-worker/**/*.test.mjs",
            "postcss/**/*.test.mjs",
            "scripts/i18n-*.test.mjs",
          ],
          exclude: ["**/node_modules/**"],
        },
      },
      {
        test: {
          name: "dom",
          globals: true,
          environment: "jsdom",
          include: ["src/**/*.test.tsx", "plugin/**/tests/*.test.js"],
          exclude: ["**/node_modules/**"],
          setupFiles: ["src/test/setup.ts"],
          css: false,
        },
      },
    ],
  },
});
