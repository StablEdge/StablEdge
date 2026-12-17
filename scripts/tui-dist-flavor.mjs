/**
 * 纯终端包按形态（团队版 `team` / StablEdge Me `me`）出包、验包的差异，tui-dist.mjs 与
 * check-tui-dist.mjs 共用；和形态无关的逻辑在 tui-dist-lib.mjs。拆出来便于单测（tui-dist-flavor.test.mjs）。
 *
 * Me 和团队版的区别（Me 终端版对齐稿 v1 §2、§5，D5）：
 * - 配置：在 tauri.conf.json 上叠 tauri.me.conf.json（JSON merge patch，同 `tauri build --config`）：
 *   externalBin 换成 `-me` 名字，resources 加 me-data/、me-captable/；
 * - 编译：客户端、宿主都多开 `me` feature，编译目录放在 `<target-dir>/me/` 下，不和团队版互冲缓存；
 * - 名字：zip 叫 `stabledge-me-tui-<版本>-<平台>`，里面的 exe 不改名（D5）；
 * - 说明：没有登录，开机自启值名 `StablEdge MeTerminalHost`，连的是 Me 图形版；
 * - 许可：zip 根放 FSL-1.1-ALv2 的 LICENSE、NOTICE，取导出覆盖层 export/me-root/ 的原文件。
 */
import fs from "node:fs";
import path from "node:path";

import { ME_BIN_RENAMES } from "./me-binaries.mjs";
import { BIN_NAME, distName, exeSuffix, HOST_BIN_NAME, readmeText } from "./tui-dist-lib.mjs";

export const FLAVOR_FLAG = "--flavor";
export const TEAM = "team";
export const ME = "me";
/** 团队版图形主程序名（tauri.conf.json 的 mainBinaryName）：Me 包里不许有。 */
const TEAM_GUI_STEM = "agent-desktop";
/** 被剥的团队桥协议文件（相对仓库根，export/me-strip.list）：里面的线上名不许进 Me 包的自有 exe。 */
export const STRIPPED_PROTOCOL_FILES = Object.freeze([
  "src-tauri/src/tui_bridge/protocol_services.rs",
  "src-tauri/src/tui_bridge/protocol_team.rs",
]);
/** 团队版的更新公钥：dev 配置里的和发行时经环境变量给的（同 check-me-flavor-configs）。 */
const TEAM_DEV_UPDATER_CONF = "scripts/tauri.updater.dev.conf.json";
const TEAM_PUBKEY_ENV = "STABLEDGE_UPDATER_PUBKEY";
/** 协议源码里带点的线上名（方法名、能力串）；错误码、事件名、字段名太泛，不取。 */
const DOTTED_WIRE_NAME = /pub const \w+: &str = "([a-z_]+(?:\.[a-z_]+)+)"/g;

/** 两种形态各自的出包取值。字面值与 flavor.rs / autostart 的取值一致（单测核对）。 */
export const FLAVORS = Object.freeze({
  [TEAM]: Object.freeze({
    id: TEAM,
    zipStem: "stabledge-tui",
    confOverlay: null,
    features: Object.freeze([]),
    targetSubdir: null,
    /** 数据目录名（`stabledge_storage_locator::DATA_DIR_NAME`），桥文件在它下面。 */
    dataDir: "StablEdge",
    licenseFiles: Object.freeze([]),
  }),
  [ME]: Object.freeze({
    id: ME,
    zipStem: "stabledge-me-tui",
    confOverlay: "tauri.me.conf.json",
    features: Object.freeze(["me"]),
    targetSubdir: "me",
    dataDir: "StablEdge Me",
    /** 相对仓库根：导出覆盖层里的许可原文，逐字节拷进 zip 根。 */
    licenseFiles: Object.freeze(["export/me-root/LICENSE", "export/me-root/NOTICE"]),
  }),
});

/** 纯终端宿主开机自启值名：数据目录名 + `TerminalHost`（同 autostart::constants）。 */
export const autostartValue = (flavor) => `${flavor.dataDir}TerminalHost`;

/** 从命令行里取出 `--flavor <team|me>`（默认 team），其余参数原样交回给 parseDistArgs。 */
export function splitFlavorArg(argv) {
  const rest = [];
  let id = TEAM;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] !== FLAVOR_FLAG) {
      rest.push(argv[i]);
      continue;
    }
    id = argv[i + 1];
    i += 1;
  }
  const flavor = FLAVORS[id];
  if (!flavor) throw new Error(`${FLAVOR_FLAG} 只能是 ${Object.keys(FLAVORS).join(" / ")}：${id}`);
  return { flavor, rest };
}

/** RFC 7396 JSON merge patch（tauri 叠加 `--config` 的规则）：对象逐键合并，数组和标量整体替换，null 删键。 */
export function mergePatch(base, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = base && typeof base === "object" && !Array.isArray(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

/** 这个形态的 tauri 配置：tauri.conf.json，Me 再叠 tauri.me.conf.json。 */
export function flavorConf(srcTauri, flavor, read = (file) => fs.readFileSync(file, "utf8")) {
  const base = JSON.parse(read(path.join(srcTauri, "tauri.conf.json")));
  if (!flavor.confOverlay) return base;
  return mergePatch(base, JSON.parse(read(path.join(srcTauri, flavor.confOverlay))));
}

/** 这个形态的编译根：团队版就是 target-dir；Me 在 `<target-dir>/me`，免得和团队版互冲缓存。 */
export const flavorTargetDir = (targetDir, flavor) =>
  flavor.targetSubdir ? path.join(targetDir, flavor.targetSubdir) : targetDir;

/** cargo 参数里 `--features` 的值追加形态 feature（团队版原样返回）。 */
export function withFlavorFeatures(args, flavor) {
  if (flavor.features.length === 0) return args;
  const at = args.indexOf("--features");
  if (at < 0) return [...args, "--features", flavor.features.join(",")];
  const out = [...args];
  out[at + 1] = [out[at + 1], ...flavor.features].join(",");
  return out;
}

/** 解包目录与归档名：`<zipStem>-<version>-<os>-<arch>`（同 tui-dist-lib 的 distName，前缀按形态）。 */
export function flavorDistName(flavor, version, platform = process.platform, arch = process.arch) {
  const teamName = distName(version, platform, arch);
  return flavor.zipStem + teamName.slice(BIN_NAME.length);
}

/**
 * 包里不许出现的文件（相对包根）：Me 包里不许有团队版名字的随包程序和图形版主程序
 * （exe 清单只许是 4 个自有 exe 加第三方运行时，对齐稿 §5）。团队版没有这一项。
 */
export function forbiddenEntries(flavor, platform = process.platform) {
  if (flavor.id !== ME) return [];
  const suffix = exeSuffix(platform);
  return [...Object.keys(ME_BIN_RENAMES), TEAM_GUI_STEM].map((stem) => `${stem}${suffix}`);
}

/**
 * Me 的内部包：`binaries/agent-sidecar-me-<triple>` 不在时改取团队版名字的同一份产物
 * `binaries/agent-sidecar-<triple>`（改名关系见 me-binaries.mjs 的 ME_BIN_RENAMES）。
 * 两个都不在、或不是改过名的随包程序时原样返回，由调用方记缺项。
 */
export function sourceOrTeamFallback(from, flavor, exists) {
  if (flavor.id !== ME || exists(from)) return from;
  const base = path.basename(from);
  for (const [team, me] of Object.entries(ME_BIN_RENAMES)) {
    if (!base.startsWith(`${me}-`)) continue;
    const fallback = path.join(path.dirname(from), team + base.slice(me.length));
    if (exists(fallback)) return fallback;
  }
  return from;
}

/** 协议源码里带点的线上名（去重，按出现顺序）。 */
export const dottedWireNames = (source) => [
  ...new Set(Array.from(source.matchAll(DOTTED_WIRE_NAME), (m) => m[1])),
];

/**
 * Me 包里我们自己的 exe 不许出现的字面量（对齐稿 v1 §5「地址」一行；团队版没有这一项），分两档：
 * - `everyExe`：团队版的更新公钥，所有自有 exe 都查；
 * - `bridgeEnds`：被剥的团队桥方法名，只查终端桥的两端（stabledge-tui、stabledge-host）。这些名字只在这两个
 *   Rust 程序里出现；sidecar 里冻结的 Python 模块路径（如 `app.agent.team.policy`）会撞上 `team.policy`
 *   这类短名，不是桥方法。
 * 导出树里没有的文件跳过。登录类方法名（`auth.login` 等）还在两端的敏感方法表里，
 * 等敏感表按形态拆开后再加；服务器地址由 release-literals 的通用规则和 Me 的空服务器表保证。
 */
export function ownForbiddenLiterals(
  flavor,
  repo,
  {
    env = process.env,
    read = (file) => fs.readFileSync(file, "utf8"),
    exists = fs.existsSync,
  } = {},
) {
  if (flavor.id !== ME) return { everyExe: [], bridgeEnds: [] };
  const keys = [env[TEAM_PUBKEY_ENV]];
  const devConf = path.join(repo, TEAM_DEV_UPDATER_CONF);
  if (exists(devConf)) keys.push(JSON.parse(read(devConf))?.plugins?.updater?.pubkey);
  const names = STRIPPED_PROTOCOL_FILES.map((rel) => path.join(repo, rel))
    .filter((file) => exists(file))
    .flatMap((file) => dottedWireNames(read(file)));
  const pubkeys = keys
    .filter((key) => typeof key === "string" && key.trim())
    .map((key) => key.trim());
  return { everyExe: [...new Set(pubkeys)], bridgeEnds: [...new Set(names)] };
}

/**
 * 进 zip 根的许可文件：`[{ from, to }]`（Me 才有）。仓库里取 export/me-root/ 覆盖层；
 * 公开导出树里覆盖层已经落到根下、export/ 不导出，退回根下的同名文件。
 */
export const licenseEntries = (repo, flavor) =>
  flavor.licenseFiles.map((rel) => {
    const overlay = path.join(repo, rel);
    const from = fs.existsSync(overlay) ? overlay : path.join(repo, path.basename(rel));
    return { from, to: path.basename(rel) };
  });

/** 包里「使用说明.txt」的正文：团队版照旧用 tui-dist-lib 的 readmeText，Me 用 [`meReadmeLines`]。 */
export function flavorReadme(flavor, version, platform = process.platform) {
  if (flavor.id !== ME) return readmeText(version, platform);
  const suffix = exeSuffix(platform);
  const tui = `${BIN_NAME}${suffix}`;
  const host = `${HOST_BIN_NAME}${suffix}`;
  return meReadmeLines({
    version,
    tui,
    host,
    bin: BIN_NAME,
    hostBin: HOST_BIN_NAME,
    platform,
  }).join("\n");
}

/**
 * Me 的使用说明（团队版的在 tui-dist-lib 的 readmeText）：没有登录，模型在终端里配；
 * 连的是 Me 图形版；开机自启值名、许可按 Me 写。
 */
export function meReadmeLines({ version, tui, host, bin, hostBin, platform }) {
  const lines = [
    `StablEdge Me 终端版 ${version}`,
    "",
    `运行：${tui}（在终端里启动）。`,
    `第一次运行 ${bin} 时，会自动在后台启动 ${hostBin}。之后它一直在后台运行，关掉终端或断开 SSH 都不会停，这样下次打开能马上连上，定时任务也照常执行。要停止它：运行 ${bin} --stop-host；也可以在任务管理器里结束 ${host}，注销或关机时它也会停止。`,
    "多个终端窗口共用同一个宿主。",
    "本机开着 StablEdge Me 图形版时，终端版直接连图形版，模型配置和对话共用；不会连 StablEdge 团队版。后台宿主在运行时打开图形版，会提示先停掉它。",
    "不用登录。第一次启动后在终端界面里添加模型供应商、填 Key（Key 只存在本机的系统凭据库里），用 /help 查看命令。",
    `检查这份包能不能用：${tui} --self-check（不弹窗口、不碰本机数据）。`,
    "",
    "有新版本时终端状态栏会提示（只提示，不自动安装），到 GitHub 发行页下载新的 zip 覆盖即可。",
    `覆盖升级或删除这个文件夹之前，先运行 ${bin} --stop-host。否则 ${host} 还在运行，文件被占用，覆盖或删除会失败。`,
  ];
  if (platform === "win32") {
    const value = autostartValue(FLAVORS[ME]);
    lines.push(
      "",
      "开机自启后台宿主：默认关。在终端版里用 /settings autostart on 打开、/settings autostart off 关掉；和 Me 图形版的开机启动只能开一个，打开一边会关掉另一边。",
      `不再用这份包时，删文件夹之前先运行 ${host} --unregister（同时撤掉开机自启和通知登记）。文件夹已经删了的，在命令行里运行：reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "${value}" /f`,
    );
  }
  lines.push("", "许可：FSL-1.1-ALv2，见同目录的 LICENSE 和 NOTICE。", "");
  return lines;
}
