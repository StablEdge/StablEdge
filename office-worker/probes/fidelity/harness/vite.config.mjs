// 对照台 harness：独立端口（默认 5199），只服务本目录入口 + 仓库 src，不进产品包。
// 在仓库根执行：node node_modules/vite/bin/vite.js --config office-worker/probes/fidelity/harness/vite.config.mjs
/* global process */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const outDir = process.env.FIDELITY_OUT ?? path.resolve(repoRoot, "office-worker/probes/.tmp-probe/fidelity-out");
const port = Number(process.env.FIDELITY_PORT ?? 5199);

/** /__fidelity/model/<name>.json → <outDir>/model/<name>.json（模型在仓库外的临时目录）。 */
const modelRoute = {
  name: "fidelity-model",
  configureServer(server) {
    server.middlewares.use("/__fidelity/model/", async (req, res) => {
      const name = path.basename(decodeURIComponent((req.url ?? "").split("?")[0]));
      try {
        const body = await readFile(path.join(outDir, "model", name));
        res.setHeader("Content-Type", "application/json");
        res.end(body);
      } catch {
        res.statusCode = 404;
        res.end("not found");
      }
    });
  },
};

export default defineConfig({
  root: here,
  // 默认 cacheDir 会落到 office-worker/node_modules（可能是联接到别的仓库），固定到已忽略的临时目录。
  cacheDir: path.resolve(repoRoot, "office-worker/probes/.tmp-probe/vite-cache"),
  plugins: [react(), modelRoute],
  clearScreen: false,
  server: {
    port,
    strictPort: true,
    host: "127.0.0.1",
    hmr: false,
    watch: { ignored: ["**/*"] },
    fs: { allow: [repoRoot] },
  },
});
