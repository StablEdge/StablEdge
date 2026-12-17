#!/usr/bin/env node
/**
 * 导出树内容指纹（Q-612「所有包出自同一棵导出树」）：把导出目录按它自己的 .gitignore 加进一个临时 git 仓库，
 * 输出 `git write-tree` 的 tree 哈希。只看文件内容和路径，和谁提交、何时提交无关；公开 main、Windows 包、
 * Linux 包各自从同一个最终头导出后算一遍，哈希一致才算同一棵树。导出目录本身不动（临时仓库在系统临时目录）。
 *
 * 用法：node scripts/me-export-tree-hash.mjs <导出目录>
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function exportTreeHash(dir) {
  const work = path.resolve(dir);
  if (!fs.existsSync(work)) throw new Error(`导出目录不存在：${work}`);
  const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), "me-tree-hash-"));
  const git = (...args) =>
    execFileSync("git", [`--git-dir=${gitDir}`, `--work-tree=${work}`, ...args], {
      cwd: work,
      maxBuffer: 1 << 28,
    })
      .toString("utf8")
      .trim();
  try {
    git("init", "-q");
    // 行尾按原样记，不因本机 autocrlf 改内容；文件模式不看（Windows 上没有可执行位）。
    git("config", "core.autocrlf", "false");
    git("config", "core.filemode", "false");
    git("add", "-A");
    return git("write-tree");
  } finally {
    fs.rmSync(gitDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("用法：node scripts/me-export-tree-hash.mjs <导出目录>");
    process.exit(2);
  }
  console.log(exportTreeHash(dir));
}
