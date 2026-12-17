// 导出任务节点规格给宿主 Rust 版改图：`protocol/node-v1/task-builder-schemas.json`。
//
// 真源是 `src/features/task/builder/taskBuilderSchemas.ts`（由 TS 的 NodeSpec 算出），这里只负责
// 经 tsx 载入它、写盘或比对。`--check`：只比对不写，生成物和真源不一致时退出码 1。
//
// 用法：node scripts/gen-task-builder-schemas.mjs [--check]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { register } from "tsx/esm/api";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUTPUT = "protocol/node-v1/task-builder-schemas.json";
const SOURCE = "src/features/task/builder/taskBuilderSchemas.ts";
const CHECK_FLAG = "--check";

async function render() {
  const unregister = register();
  try {
    const module = await import(pathToFileURL(path.join(repo, SOURCE)).href);
    return module.renderTaskBuilderSchemaDocument();
  } finally {
    await unregister();
  }
}

async function main() {
  const check = process.argv.includes(CHECK_FLAG);
  const target = path.join(repo, OUTPUT);
  const next = await render();
  const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
  if (check) {
    if (current !== next) {
      console.error(`${OUTPUT} is stale; run: node scripts/gen-task-builder-schemas.mjs`);
      process.exit(1);
    }
    console.log(`${OUTPUT} is up to date`);
    return;
  }
  if (current === next) {
    console.log(`${OUTPUT} unchanged`);
    return;
  }
  fs.writeFileSync(target, next, "utf8");
  console.log(`wrote ${OUTPUT}`);
}

await main();
