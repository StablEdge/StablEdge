#!/usr/bin/env node
/**
 * 官方桌面版发布：GitHub Release 归档 + OSS 不可变目录 + stable manifest 原子切换。
 *
 * 聚合目录契约（STABLEDGE_RELEASE_ARTIFACT_DIR）：
 *   windows-x86_64/StablEdge_<version>_x64-nsis.exe[.sig]   内核，只给 updater
 *   windows-x86_64/StablEdge_<version>_x64-setup.exe        安装器外壳，只供下载，无 .sig
 *   darwin-aarch64/StablEdge.app.tar.gz[.sig]
 *   darwin-x86_64/StablEdge.app.tar.gz[.sig]
 * latest.json 只登记 updater 产物；外壳与它们一起传 GitHub Release 与 OSS 版本目录。
 * Windows 为什么拆成两份见 docs/安装器与更新方案.md §3.5。
 *
 * 必需 ENV：
 *   STABLEDGE_GITHUB_REPOSITORY=owner/repo
 *   STABLEDGE_OSS_URI=oss://bucket/desktop
 *   STABLEDGE_CDN_BASE_URL=https://cdn.example.com/desktop
 * 上传工具：gh、ossutil（凭据由各自官方机制注入，不经本脚本参数）。
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { windowsArtifactNames } from "./installer-shell-release.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = new Set(process.argv.slice(2));
const dryRun = argv.has("--dry-run");
const rollbackArg = process.argv.slice(2).find((arg) => arg.startsWith("--rollback-manifest="));
const rollbackManifest = rollbackArg?.slice("--rollback-manifest=".length);

function die(message) {
  console.error(`[publish-release] FAIL: ${message}`);
  process.exit(1);
}

function run(command, args) {
  console.log(`[publish-release] ${dryRun ? "DRY " : ""}${command} ${args.join(" ")}`);
  if (dryRun) return;
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) die(`${command} 退出 ${result.status}`);
}

function requiredEnv(name) {
  const value = process.env[name]?.replace(/\/+$/, "");
  if (!value) die(`缺少 ENV ${name}`);
  return value;
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function packageInfo() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
}

function collectArtifacts(root, version) {
  const definitions = [
    {
      platform: "windows-x86_64",
      source: windowsArtifactNames(version).kernel,
      published: `StablEdge_${version}_windows-x86_64-nsis.exe`,
    },
    {
      platform: "darwin-aarch64",
      source: "StablEdge.app.tar.gz",
      published: `StablEdge_${version}_darwin-aarch64.app.tar.gz`,
    },
    {
      platform: "darwin-x86_64",
      source: "StablEdge.app.tar.gz",
      published: `StablEdge_${version}_darwin-x86_64.app.tar.gz`,
    },
  ];

  return definitions.map((definition) => {
    const file = path.join(root, definition.platform, definition.source);
    const signatureFile = `${file}.sig`;
    if (!fs.existsSync(file) || !fs.existsSync(signatureFile)) {
      die(`缺少 ${definition.platform} updater artifact 或 .sig：${file}`);
    }
    const signature = fs.readFileSync(signatureFile, "utf8").trim();
    if (!signature) die(`${signatureFile} 为空`);
    return { ...definition, file, signatureFile, signature, digest: sha256(file) };
  });
}

/** 只供下载、不进 latest.json 的安装包（无 updater 签名）。 */
function collectDownloads(root, version) {
  const platform = "windows-x86_64";
  const file = path.join(root, platform, windowsArtifactNames(version).setup);
  if (!fs.existsSync(file)) die(`缺少 ${platform} 安装器外壳：${file}`);
  const published = `StablEdge_${version}_windows-x86_64-setup.exe`;
  return [{ platform, file, published, digest: sha256(file) }];
}

async function verifyCdn(url, expectedHash) {
  if (dryRun) return;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) die(`CDN 回验失败 ${response.status}: ${url}`);
  const actual = createHash("sha256")
    .update(Buffer.from(await response.arrayBuffer()))
    .digest("hex");
  if (actual !== expectedHash) die(`CDN SHA-256 不一致: ${url}`);
}

async function main() {
  const ossRoot = requiredEnv("STABLEDGE_OSS_URI");
  const cdnRoot = requiredEnv("STABLEDGE_CDN_BASE_URL");

  if (rollbackManifest) {
    if (!fs.existsSync(rollbackManifest)) die(`撤回 manifest 不存在：${rollbackManifest}`);
    const stableUri = `${ossRoot}/channels/stable/latest.json`;
    run("ossutil", ["cp", "-f", rollbackManifest, stableUri]);
    console.log("[publish-release] stable 指针已恢复；已升级客户端不会自动降级。");
    return;
  }

  const repository = requiredEnv("STABLEDGE_GITHUB_REPOSITORY");
  const { version } = packageInfo();
  const tag = `v${version}`;
  const artifactRoot =
    process.env.STABLEDGE_RELEASE_ARTIFACT_DIR ?? path.join(ROOT, "release-artifacts");
  const artifacts = collectArtifacts(artifactRoot, version);
  const downloads = collectDownloads(artifactRoot, version);
  const versionPrefix = `releases/${version}`;
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "stabledge-release-"));

  try {
    const githubFiles = [];
    for (const artifact of artifacts) {
      const staged = path.join(stageDir, artifact.published);
      fs.copyFileSync(artifact.file, staged);
      fs.copyFileSync(artifact.signatureFile, `${staged}.sig`);
      githubFiles.push(staged, `${staged}.sig`);
    }
    for (const download of downloads) {
      const staged = path.join(stageDir, download.published);
      fs.copyFileSync(download.file, staged);
      githubFiles.push(staged);
    }

    if (!dryRun) {
      const exists =
        spawnSync("gh", ["release", "view", tag, "--repo", repository], {
          stdio: "ignore",
          shell: process.platform === "win32",
        }).status === 0;
      if (!exists) {
        run("gh", [
          "release",
          "create",
          tag,
          "--repo",
          repository,
          "--title",
          tag,
          "--generate-notes",
        ]);
      }
    } else {
      console.log(`[publish-release] DRY ensure GitHub Release ${repository}@${tag}`);
    }
    run("gh", ["release", "upload", tag, "--repo", repository, "--clobber", ...githubFiles]);

    const platforms = {};
    for (const artifact of artifacts) {
      const objectUri = `${ossRoot}/${versionPrefix}/${artifact.published}`;
      run("ossutil", ["cp", "-f", artifact.file, objectUri]);
      run("ossutil", ["cp", "-f", artifact.signatureFile, `${objectUri}.sig`]);
      const url = `${cdnRoot}/${versionPrefix}/${artifact.published}`;
      await verifyCdn(url, artifact.digest);
      platforms[artifact.platform] = { url, signature: artifact.signature };
    }
    for (const download of downloads) {
      run("ossutil", [
        "cp",
        "-f",
        download.file,
        `${ossRoot}/${versionPrefix}/${download.published}`,
      ]);
      await verifyCdn(`${cdnRoot}/${versionPrefix}/${download.published}`, download.digest);
    }

    const manifest = {
      version,
      notes: process.env.STABLEDGE_RELEASE_NOTES ?? "",
      pub_date: new Date().toISOString(),
      platforms,
    };
    const manifestFile = path.join(stageDir, "latest.json");
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    const immutableManifestUri = `${ossRoot}/${versionPrefix}/latest.json`;
    const temporaryUri = `${ossRoot}/channels/stable/latest.${version}.${Date.now()}.tmp`;
    const stableUri = `${ossRoot}/channels/stable/latest.json`;
    run("ossutil", ["cp", "-f", manifestFile, immutableManifestUri]);
    run("ossutil", ["cp", "-f", manifestFile, temporaryUri]);
    run("ossutil", ["cp", "-f", temporaryUri, stableUri]);
    run("ossutil", ["rm", temporaryUri]);
    console.log(`[publish-release] OK ${tag} -> ${stableUri}`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

await main();
