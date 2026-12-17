#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [generatorScript, ...relativeFiles] = process.argv.slice(2);

if (!generatorScript || relativeFiles.length === 0) {
  console.error(
    "usage: node scripts/check-generated-files.mjs <npm-generator-script> <file> [file...]",
  );
  process.exit(2);
}

const snapshots = new Map(
  relativeFiles.map((relativeFile) => {
    const absolute = path.resolve(root, relativeFile);
    return [relativeFile, fs.existsSync(absolute) ? fs.readFileSync(absolute) : null];
  }),
);

const result = spawnSync("npm", ["run", generatorScript], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (result.status !== 0) process.exit(result.status ?? 1);

const changed = [];
for (const [relativeFile, before] of snapshots) {
  const absolute = path.resolve(root, relativeFile);
  const after = fs.existsSync(absolute) ? fs.readFileSync(absolute) : null;
  if (before === null || after === null || !before.equals(after)) changed.push(relativeFile);
}

if (changed.length > 0) {
  console.error(
    `[check:generated] ${generatorScript} changed generated files; commit the refreshed output:\n${changed
      .map((file) => `  - ${file}`)
      .join("\n")}`,
  );
  process.exit(1);
}

console.log(`[check:generated] ${generatorScript}: generated files are current`);
