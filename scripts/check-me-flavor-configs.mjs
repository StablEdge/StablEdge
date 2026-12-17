/**
 * check-me-flavor 的 Tauri 配置核对（me 分支专有）：团队版与 Me 的 `tauri*.conf.json`、
 * NSIS 钩子、随包二进制名和 dev 端口必须各自与 `flavor.rs` 的形态值一致，且两者能并行安装、并行运行。
 * 只读文件，返回失败说明，不退出进程。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ME_BIN_RENAMES } from "./me-binaries.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_TAURI = path.join(ROOT, "src-tauri");
export const BASE_CONF = path.join(SRC_TAURI, "tauri.conf.json");
export const ME_CONF = path.join(SRC_TAURI, "tauri.me.conf.json");
const ME_DEV_CONF = path.join(SRC_TAURI, "tauri.me.dev.conf.json");
const DEV_SCRIPT = path.join(ROOT, "scripts", "dev-me.mjs");
const WIN_TRIPLE = "x86_64-pc-windows-msvc";
/**
 * Me 的应用内更新清单，按顺序试：先 GitHub Releases 里的 latest.json（Q-531，用户 12-14 定），连不上再试
 * 国内备用地址 stabledge.cn（用户 12-17 Q-611 定 GitHub 优先）。和前端 ME_UPDATE_POLICY_URLS 同序。
 */
export const ME_UPDATER_ENDPOINTS = [
  "https://github.com/stabledge/stabledge/releases/latest/download/latest.json",
  "https://stabledge.cn/me/latest.json",
];
const MINISIGN_PUBKEY_HEADER = "untrusted comment: minisign public key";
/** 团队版 dev 更新配置：Me 的公钥不能和它、也不能和团队版发行公钥相同。 */
const TEAM_DEV_UPDATER_CONF = path.join(ROOT, "scripts", "tauri.updater.dev.conf.json");
const TEAM_PUBKEY_ENV = "STABLEDGE_UPDATER_PUBKEY";

const read = (file) => fs.readFileSync(file, "utf-8");
export const readJson = (file) => JSON.parse(read(file));

/**
 * Me 的 `plugins.updater`：必须配，地址只能是 ME_UPDATER_ENDPOINTS（顺序也要一致），公钥是 minisign 公钥且不是团队版的。
 * `teamKeys`：团队版用过的公钥（没有的项跳过）。
 */
export function meUpdaterFailures(updater, teamKeys = []) {
  if (!updater || typeof updater !== "object")
    return ["tauri.me.conf.json 必须配置 plugins.updater（Q-531）"];
  const failures = [];
  if (JSON.stringify(updater.endpoints) !== JSON.stringify(ME_UPDATER_ENDPOINTS))
    failures.push(
      `tauri.me.conf.json updater.endpoints 只能是 [${ME_UPDATER_ENDPOINTS.join(", ")}]`,
    );
  const pubkey = typeof updater.pubkey === "string" ? updater.pubkey.trim() : "";
  if (!Buffer.from(pubkey, "base64").toString("utf-8").startsWith(MINISIGN_PUBKEY_HEADER))
    failures.push("tauri.me.conf.json updater.pubkey 必须是 .key.pub 原文（minisign 公钥）");
  else if (teamKeys.some((key) => typeof key === "string" && key.trim() === pubkey))
    failures.push("tauri.me.conf.json updater.pubkey 与团队版更新公钥相同，两边不能混用");
  if (updater.dangerousInsecureTransportProtocol)
    failures.push("tauri.me.conf.json updater 不得开 dangerousInsecureTransportProtocol");
  return failures;
}

/** `flavor` 是 `{ team: {...}, me: {...} }`，取自 flavor.rs 两个 values 块。 */
export function tauriConfigFailures(flavor) {
  const failures = [];
  const fail = (message) => failures.push(message);
  const base = readJson(BASE_CONF);
  const me = readJson(ME_CONF);
  const meDev = readJson(ME_DEV_CONF);
  if (base.productName !== flavor.team.DISPLAY_NAME)
    fail("tauri.conf.json productName 与团队档 DISPLAY_NAME 不一致");
  if (base.identifier !== flavor.team.APP_IDENTIFIER)
    fail("tauri.conf.json identifier 与团队档 APP_IDENTIFIER 不一致");
  if (me.productName !== flavor.me.DISPLAY_NAME)
    fail(`tauri.me.conf.json productName 应为 ${flavor.me.DISPLAY_NAME}`);
  if (me.identifier !== flavor.me.APP_IDENTIFIER)
    fail(`tauri.me.conf.json identifier 应为 ${flavor.me.APP_IDENTIFIER}`);
  const schemes = (c) => JSON.stringify(c.plugins?.["deep-link"]?.desktop?.schemes ?? []);
  if (schemes(base) !== JSON.stringify([flavor.team.DEEP_LINK_SCHEME]))
    fail("tauri.conf.json deep-link schemes 与团队档不一致");
  if (schemes(me) !== JSON.stringify([flavor.me.DEEP_LINK_SCHEME]))
    fail("tauri.me.conf.json deep-link schemes 与 me 档不一致");
  // 团队版 dev 更新配置在 Me 公开导出树里被剥（export/me-strip.list）：不存在就只核环境变量里的团队公钥。
  const teamKeys = [
    fs.existsSync(TEAM_DEV_UPDATER_CONF)
      ? readJson(TEAM_DEV_UPDATER_CONF).plugins?.updater?.pubkey
      : undefined,
    process.env[TEAM_PUBKEY_ENV],
  ];
  failures.push(...meUpdaterFailures(me.plugins?.updater, teamKeys));
  // 安装包由用户自己签（tauri signer sign），构建机不碰私钥。
  if (me.bundle?.createUpdaterArtifacts !== false)
    fail("tauri.me.conf.json 必须显式 createUpdaterArtifacts: false");
  if (!Array.isArray(me.bundle?.fileAssociations) || me.bundle.fileAssociations.length > 0)
    fail("tauri.me.conf.json 必须清空 fileAssociations，避免抢走团队版的 .seplugin 关联");

  // 数组在配置合并里整体替换：团队版窗口定义改了，Me 不跟着改就会悄悄沿用旧值。
  const norm = (w) => JSON.stringify({ ...w, title: undefined });
  const bw = base.app?.windows ?? [];
  const mw = me.app?.windows ?? [];
  if (bw.length !== mw.length || bw.some((w, i) => norm(w) !== norm(mw[i])))
    fail("tauri.me.conf.json app.windows 与 tauri.conf.json 不一致（除 title 外必须相同）");
  for (const w of mw)
    if (w.title !== flavor.me.DISPLAY_NAME)
      fail(`tauri.me.conf.json 窗口 ${w.label} 的 title 应为 ${flavor.me.DISPLAY_NAME}`);

  const meBins = me.bundle?.externalBin ?? [];
  if (meBins.some((bin) => bin.includes("wfp-helper")))
    fail("Me 不得打包 stabledge-wfp-helper（系统服务名与团队版共用）");
  const stems = (bins) => bins.map((bin) => path.posix.basename(bin)).sort();
  const expect = (side) => [flavor[side].SIDECAR_BIN_STEM, flavor[side].CONNECTOR_BIN_STEM].sort();
  const teamBins = (base.bundle?.externalBin ?? []).filter((bin) => !bin.includes("wfp-helper"));
  if (JSON.stringify(stems(teamBins)) !== JSON.stringify(expect("team")))
    fail("tauri.conf.json externalBin 与团队档 *_BIN_STEM 不一致");
  if (JSON.stringify(stems(meBins)) !== JSON.stringify(expect("me")))
    fail("tauri.me.conf.json externalBin 与 me 档 *_BIN_STEM 不一致");
  if (JSON.stringify(Object.values(ME_BIN_RENAMES).sort()) !== JSON.stringify(expect("me")))
    fail("scripts/me-binaries.mjs ME_BIN_RENAMES 与 me 档 *_BIN_STEM 不一致");

  // 团队版安装 / 升级 / 卸载时按映像名强杀进程；Me 任何一个进程同名都会被误杀。
  const baseHooksRel = base.bundle?.windows?.nsis?.installerHooks ?? "./windows/hooks.nsi";
  const killed = new Set(
    [
      ...read(path.join(SRC_TAURI, baseHooksRel)).matchAll(/taskkill\s+\/F\s+\/IM\s+([^\s']+)/gi),
    ].map((m) => m[1].toLowerCase()),
  );
  if (!me.mainBinaryName)
    fail("tauri.me.conf.json 必须设置 mainBinaryName（agent-desktop.exe 会被团队版安装器杀掉）");
  const images = [
    me.mainBinaryName && `${me.mainBinaryName}.exe`,
    ...stems(meBins).flatMap((s) => [`${s}.exe`, `${s}-${WIN_TRIPLE}.exe`]),
  ].filter(Boolean);
  for (const image of images)
    if (killed.has(image.toLowerCase())) fail(`Me 进程 ${image} 在团队版 hooks 的 taskkill 名单里`);
  const hooksRel = me.bundle?.windows?.nsis?.installerHooks;
  if (!hooksRel || hooksRel === baseHooksRel)
    fail("tauri.me.conf.json 必须使用独立的 NSIS 安装钩子");
  else {
    const hooks = read(path.join(SRC_TAURI, hooksRel));
    if (/taskkill\s+\/F\s+\/IM/i.test(hooks))
      fail(`${hooksRel} 不得按进程名结束进程，会杀掉并行运行的团队版`);
    if (/--uninstall-service/.test(hooks)) fail(`${hooksRel} 不得卸载 wfp-helper 系统服务`);
  }

  const port = (url) => new URL(url).port;
  const meDevPort = port(meDev.build.devUrl);
  if (meDevPort === port(base.build.devUrl)) fail(`Me dev 端口（${meDevPort}）不能与团队版相同`);
  const scriptPort = /const DEV_PORT = "(\d+)"/.exec(read(DEV_SCRIPT))?.[1];
  if (scriptPort !== meDevPort)
    fail(
      `dev-me.mjs DEV_PORT（${scriptPort}）与 tauri.me.dev.conf.json 端口（${meDevPort}）不一致`,
    );
  return failures;
}
