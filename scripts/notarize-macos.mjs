#!/usr/bin/env node
/**
 * P9-4：macOS notarize + staple 薄包装。
 *
 * 用法：`node scripts/notarize-macos.mjs <path-to-dmg-or-app>`
 *
 * 时序（与 docs/release-signing.md 中 macOS 签名时序图对齐）：
 *   1. Tauri bundler 在 build 阶段已经用 `bundle.macOS.signingIdentity`（由
 *      release.mjs 通过 `--config` 注入，凭据未注入时为空，build 不签名）
 *      签好 `.app` 内部 binary + `.app` 自身。
 *   2. `.dmg` 完成后由 release.mjs 在 post check-bundle 之前调用本脚本：
 *      - `xcrun notarytool submit <dmg> --keychain-profile <profile> --wait`
 *        → Apple 公证服务返回 ticket；
 *      - `xcrun stapler staple <dmg>` → 把 ticket 钉到 .dmg 上，离线机器
 *        也能通过 Gatekeeper 验证。
 *
 * **凭据进程参数安全**（评审第六轮 / 第七轮 / 第九轮 finding Medium 收口）：
 *   红线核心 = **私钥内容（.p8 文件内容 / PFX 密码）任何阶段都不进进程参数**。
 *   `keyId` / `issuerId` / `.p8` 路径相对低敏（手册原文明确把它们与"App
 *   Store Connect API Key 私钥内容"分开命名），单独泄漏不能签名。
 *
 *   分阶段约束：
 *     - **release / CI / submit 阶段（本脚本运行所在阶段）**：严格 keychain
 *       profile 模式——仅传 `--keychain-profile <profile>`（公开值），
 *       notarytool 从 macOS keychain 取私钥引用，args 不带任何 secret，
 *       本脚本 args 不再出现 `--key` / `--key-id` / `--issuer`。
 *     - **ops 一次性导入阶段（不在本脚本范围）**：ops 在有桌面会话的
 *       macOS runner 主机本地执行 `xcrun notarytool store-credentials
 *       <profile>` 把凭据存进 keychain。两种可选形态：
 *         · 形态 A（优先实测）：不带认证 args 走交互式 prompt（部分 Xcode
 *           版本支持）；
 *         · 形态 B（受控例外）：带 `--key <p8>` `--key-id <id>` `--issuer
 *           <issuer>` 是 Apple 手册标准形态，手敲一次性命令、ps 范围短暂
 *           可见、导入完成立刻销毁 .p8 文件。
 *       两种形态对 release / CI 阶段透明——结束后 keychain 里有 profile，
 *       后续 release / CI 调用本脚本时 args 无 secret。
 *     - **严禁**：把 `store-credentials` 的任意带 args 形态写进 `.sh` /
 *       `.gitlab-ci.yml` / repo 文件 / GitLab job script——这是 ops 在 runner
 *       主机本地手敲一次性命令，不进流水线。
 *
 *   详细原理 / 边界 / 形态选择见 docs/release-signing.md §3.4 / §6。
 *
 * ENV（齐全才走真路径，否则按 STABLEDGE_RELEASE_SIGNED 决定 dry-run / fail）：
 *   - APPLE_NOTARYTOOL_PROFILE   (keychain 中预先 store-credentials 的 profile 名)
 *
 * `STABLEDGE_RELEASE_SIGNED` 三态语义（与 release.mjs::resolveSigningMode 对齐）：
 *   - 未设：凭据齐则真公证 + staple；缺则 dry-run，不阻塞流程；
 *   - `=0`：**强制 dry-run**（即便凭据齐也跳过 notarytool / stapler，便于
 *     CI 在凭据已注入但要"只过流程不真公证"的场景压住真签名）；
 *   - `=1`：**强制真公证**——任何 ENV 缺失立刻 hard fail（不允许"以为公证
 *     了其实没公证"）。
 *
 * Windows 不需要本脚本：Windows Authenticode 由 Tauri bundler 通过
 * `bundle.windows.signCommand` 原生回调完成 binary / installer 双层签名，
 * 无需后置补步。
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";

function info(msg) {
  console.log(`[notarize-macos] ${msg}`);
}
function die(msg, code = 1) {
  console.error(`[notarize-macos] FAIL: ${msg}`);
  process.exit(code);
}

function main() {
  if (process.platform !== "darwin") {
    die(`本脚本仅支持 darwin（macOS），当前 platform=${process.platform}。`, 2);
  }

  const target = process.argv[2];
  if (!target) {
    die("usage: notarize-macos.mjs <path-to-dmg-or-app>", 2);
  }
  if (!fs.existsSync(target)) {
    die(`目标文件不存在：${target}`);
  }

  const profile = process.env.APPLE_NOTARYTOOL_PROFILE;

  const credsPresent = Boolean(profile);
  const explicit = process.env.STABLEDGE_RELEASE_SIGNED;
  const strict = explicit === "1";

  // 评审收口（finding Medium）：显式 dry-run 路径——`STABLEDGE_RELEASE_SIGNED=0`
  // 时即便凭据齐也跳过，与 release.mjs::resolveSigningMode() 行为对齐（CI dry
  // smoke 在凭据已注入但要"只过流程不真签"的场景下，必须有显式开关压住真签名）。
  if (explicit === "0") {
    info(
      "STABLEDGE_RELEASE_SIGNED=0：显式 dry-run，跳过 notarize / staple（即便凭据齐也不调 notarytool）。",
    );
    return;
  }

  if (!credsPresent) {
    if (strict) {
      die(
        "STABLEDGE_RELEASE_SIGNED=1 但 notarytool 凭据不齐：需要在 macOS keychain 中预先" +
          " `xcrun notarytool store-credentials <profile>` 注入凭据，并通过" +
          " APPLE_NOTARYTOOL_PROFILE 传入该 profile 名。",
      );
    }
    info(
      `dry-run 模式（凭据未注入；strict=${strict ? "1" : "0"}）：跳过 notarize / staple。` +
        " 切真签名前请按 docs/release-signing.md 注入 keychain profile 与 ENV。",
    );
    return;
  }

  // 评审收口（review6 / 7 / 9 finding Medium：notarize 凭据进程参数泄漏）：
  // release / CI 阶段 args 严格只用 `--keychain-profile <profile>`，profile 名
  // 是 keychain 条目标识符（公开值）。.p8 私钥内容已在 ops 一次性导入阶段进
  // keychain，本阶段不再出现任何 secret args。详见顶部注释 / docs/release-
  // signing.md §3.4。日志只打 profile 名（公开值）。
  info(`notarytool submit ${target} (keychain-profile=${profile})`);
  try {
    execFileSync(
      "xcrun",
      ["notarytool", "submit", target, "--keychain-profile", profile, "--wait"],
      { stdio: "inherit" },
    );
  } catch (e) {
    die(`notarytool submit 失败：${e.message}`);
  }

  // .app 不需要 staple（它是 bundle 目录，stapler 只支持 dmg / pkg / installer）；
  // 仅当 target 以 .dmg / .pkg 结尾时调 staple。
  if (/\.(dmg|pkg)$/i.test(target)) {
    info(`stapler staple ${target}`);
    try {
      execFileSync("xcrun", ["stapler", "staple", target], { stdio: "inherit" });
    } catch (e) {
      die(`stapler staple 失败：${e.message}`);
    }
  } else {
    info(`目标不是 .dmg / .pkg，跳过 stapler staple（${target}）。`);
  }

  info(`notarize + staple OK · ${target}`);
}

main();
