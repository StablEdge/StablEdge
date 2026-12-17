/**
 * 安装器外壳（`installer/`）的发版集成（I4，见 docs/安装器与更新方案.md §3.5）。
 *
 * NSIS 包（内核）照常由 `tauri build` 产出、做代码签名并生成 updater `.sig`。之后：
 *   1. 内核连同 `.sig` 改名为 `…-nsis.exe`，只给 updater 用；改名不动字节，`.sig` 仍然有效；
 *   2. 从 bundler 渲染出的 installer.nsi 累加安装后文件总字节数（外壳的进度分母与「所需空间」）；
 *   3. 以改名后的内核为资源构建外壳（build.rs 自己算内核 SHA-256，数据版本取自 storage-locator）；
 *   4. 外壳签名一次，占用对外的 `…-setup.exe` 名字。
 * release.mjs 负责调度；check-bundle.mjs 用本模块的纯函数校验产物；publish-release.mjs 取文件名。
 * 外壳版本与 package.json 一致由 check:version（check-structure.ts）负责，这里不重复。
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SHELL_MANIFEST = path.join("installer", "Cargo.toml");
export const SHELL_TARGET_DIR = path.join("installer", "target");
/** installer/Cargo.toml 的 `[[bin]] name`。 */
export const SHELL_BINARY = "stabledge-setup.exe";
/** `tauri build` 会给应用 crate 加这个特性；直接用 cargo 构建时要自己加，否则按开发模式编译。 */
export const SHELL_FEATURES = "tauri/custom-protocol";
/** 与 installer/build.rs 的 ENV_KERNEL / ENV_INSTALLED_BYTES 同名。 */
export const ENV_KERNEL = "STABLEDGE_INSTALLER_KERNEL";
export const ENV_INSTALLED_BYTES = "STABLEDGE_INSTALLER_INSTALLED_BYTES";
export const SIG_EXT = ".sig";
/** tauri-build 与 generate_context! 都会把这个环境变量里的 JSON 合并进 installer/tauri.conf.json。 */
export const ENV_TAURI_CONFIG = "TAURI_CONFIG";
/** 外壳 productName 的后缀，与 installer/tauri.conf.json 的写法一致。 */
export const SHELL_PRODUCT_SUFFIX = " Setup";

/**
 * 白标：外壳 exe 的 productName（文件属性里的产品名）随品牌显示名变，构建外壳时合进 cargo 的环境变量。
 * 默认品牌返回空对象，构建环境和现在完全一样。只叠加 productName：app.windows 是数组，叠加会整个替换，
 * 窗口标题改由 installer/src/main.rs 运行时读 brand_generated.rs 设置。identifier 属身份层，不动。
 * @param brand NormalizedBrand（scripts/brand/load.mjs）
 */
export function shellBrandEnv(brand) {
  if (brand.isDefault) return {};
  const overlay = { productName: `${brand.displayName}${SHELL_PRODUCT_SUFFIX}` };
  return { [ENV_TAURI_CONFIG]: JSON.stringify(overlay) };
}

/** Windows 安装包文件名：`setup` 是 bundler 原来给 NSIS 包的名字，I4 起归外壳。 */
export function windowsArtifactNames(version) {
  const stem = `StablEdge_${version}_x64`;
  return Object.freeze({ setup: `${stem}-setup.exe`, kernel: `${stem}-nsis.exe` });
}

export const nsisBundleDir = (releaseDir) => path.join(releaseDir, "bundle", "nsis");
/** bundler 渲染出的 NSIS 脚本（tauri-cli 2.x 固定写在这里，构建后保留）。 */
export const renderedNsiPath = (releaseDir) =>
  path.join(releaseDir, "nsis", "x64", "installer.nsi");
export const shellBuildOutput = (repoRoot) =>
  path.join(repoRoot, SHELL_TARGET_DIR, "release", SHELL_BINARY);

// ── 安装后文件总字节数 ───────────────────────────────────────

const MAIN_DEFINE = /^!define MAINBINARYSRCPATH "([^"]+)"$/;
const MAIN_FILE_LINE = 'File "${MAINBINARYSRCPATH}"';
const RESOURCE_FILE_LINE = /^File \/a "\/oname=([^"]+)" "([^"]+)"$/;
/** WebView2 引导程序释放到 `$TEMP`、装完即删，不是安装后文件。 */
const TEMP_FILE_LINE = /^File "\/oname=\$TEMP\\/;

/**
 * 从渲染后的 installer.nsi 列出安装进 `$INSTDIR` 的文件 `{ dest, source }`：主程序
 * （`File "${MAINBINARYSRCPATH}"`）加资源与 sidecar（`File /a "/oname=<dest>" "<source>"`）。
 * 认不出的 File 写法直接报错：漏算一类文件，进度会在最后一段卡住不动。
 */
export function parseInstalledFiles(nsiText) {
  let mainSource = null;
  let mainLines = 0;
  const files = [];
  for (const raw of nsiText.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    const define = MAIN_DEFINE.exec(line);
    if (define) mainSource = define[1];
    if (!/^File\b/.test(line) || TEMP_FILE_LINE.test(line)) continue;
    if (line === MAIN_FILE_LINE) {
      mainLines += 1;
      continue;
    }
    const resource = RESOURCE_FILE_LINE.exec(line);
    if (!resource) throw new Error(`installer.nsi: unrecognized File line: ${line}`);
    files.push({ dest: resource[1], source: resource[2] });
  }
  if (!mainSource || mainLines !== 1) {
    throw new Error(`installer.nsi: expected one main binary, found ${mainLines}`);
  }
  files.unshift({ dest: path.win32.basename(mainSource), source: mainSource });
  const dests = new Set(files.map((file) => file.dest.toLowerCase()));
  if (dests.size !== files.length) throw new Error("installer.nsi: duplicate install destination");
  return files;
}

/** 卸载程序（uninstall.exe）由内核运行时生成，不在列表里，几百 KB 的误差不影响进度。 */
export function installedBytes(files, sizeOf = (file) => fs.statSync(file).size) {
  return files.reduce((sum, file) => sum + sizeOf(file.source), 0);
}

// ── 内核改名 ─────────────────────────────────────────────────

/** 把 bundler 产出的 NSIS 包与 `.sig` 改名为内核名；返回内核的绝对路径。 */
export function renameKernel(nsisDir, names) {
  const from = path.join(nsisDir, names.setup);
  const to = path.join(nsisDir, names.kernel);
  fs.renameSync(from, to);
  if (fs.existsSync(`${from}${SIG_EXT}`)) fs.renameSync(`${from}${SIG_EXT}`, `${to}${SIG_EXT}`);
  return to;
}

// ── 外壳内嵌内核 ─────────────────────────────────────────────

export const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** 定位探针：NSIS 存根之后即是压缩数据，64 KiB 足以在外壳里唯一定位内核开头。 */
const EMBED_PROBE_BYTES = 64 * 1024;

/** 内核在外壳里逐字节出现的偏移；找不到返回 -1。 */
export function embeddedOffset(shell, kernel) {
  if (kernel.length === 0) return -1;
  const probe = kernel.subarray(0, Math.min(EMBED_PROBE_BYTES, kernel.length));
  for (let at = shell.indexOf(probe); at >= 0; at = shell.indexOf(probe, at + 1)) {
    if (shell.subarray(at, at + kernel.length).equals(kernel)) return at;
  }
  return -1;
}

/**
 * 外壳运行时按内嵌的 KERNEL_SHA256 复核释放出的内核：常量与字节都得是 updater 产物本身，
 * 否则对外安装包装的不是 updater 分发的那个版本，或者装机时报内核损坏。
 */
export function shellKernelIssues(shell, kernel) {
  const issues = [];
  const hash = sha256Hex(kernel);
  if (!shell.includes(Buffer.from(hash, "ascii"))) {
    issues.push(`外壳内嵌的内核哈希不是 updater 产物的 SHA-256（${hash}）`);
  }
  if (embeddedOffset(shell, kernel) < 0) {
    issues.push("外壳里找不到与 updater 产物逐字节一致的内核");
  }
  return issues;
}

// ── updater 签名（minisign，与 tauri-plugin-updater 的 minisign-verify 同一套规则） ──

const ALG_LEGACY = "Ed";
/** 预哈希：签的是 BLAKE2b-512(文件)；tauri bundler 出的签名都是这种。 */
const ALG_PREHASHED = "ED";
const ALG_BYTES = 2;
const KEY_ID_BYTES = 8;
const PUBLIC_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const TRUSTED_PREFIX = "trusted comment: ";

/** Tauri 的公钥与 `.sig` 都是「整份 minisign 文本」再做一次 base64。 */
const minisignLines = (base64Text) =>
  Buffer.from(base64Text.trim(), "base64").toString("utf8").split(/\r?\n/);
const base64Line = (line) => Buffer.from((line ?? "").trim(), "base64");

function decodePublicKey(pubkey) {
  const bin = base64Line(minisignLines(pubkey)[1]);
  if (bin.length !== ALG_BYTES + KEY_ID_BYTES + PUBLIC_KEY_BYTES) return null;
  const key = createPublicKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: bin.subarray(ALG_BYTES + KEY_ID_BYTES).toString("base64url"),
    },
    format: "jwk",
  });
  return { keyId: bin.subarray(ALG_BYTES, ALG_BYTES + KEY_ID_BYTES), key };
}

function decodeSignature(sigText) {
  const [, first, trusted = "", second] = minisignLines(sigText);
  const bin = base64Line(first);
  const global = base64Line(second);
  if (bin.length !== ALG_BYTES + KEY_ID_BYTES + SIGNATURE_BYTES) return null;
  if (global.length !== SIGNATURE_BYTES || !trusted.startsWith(TRUSTED_PREFIX)) return null;
  const alg = bin.subarray(0, ALG_BYTES).toString("latin1");
  if (alg !== ALG_LEGACY && alg !== ALG_PREHASHED) return null;
  return {
    prehashed: alg === ALG_PREHASHED,
    keyId: bin.subarray(ALG_BYTES, ALG_BYTES + KEY_ID_BYTES),
    signature: bin.subarray(ALG_BYTES + KEY_ID_BYTES),
    trustedComment: Buffer.from(trusted.slice(TRUSTED_PREFIX.length), "utf8"),
    global,
  };
}

/**
 * 用发行公钥（STABLEDGE_UPDATER_PUBKEY，即 tauri 配置里的 pubkey）验 `.sig` 是否签的就是 data。
 * 通过返回 null，否则返回原因。改名不动字节；签名之后谁再改内核（如补签），这里就会红。
 */
export function verifyUpdaterSignature(data, sigText, pubkey) {
  let publicKey;
  let sig;
  try {
    publicKey = decodePublicKey(pubkey);
    sig = decodeSignature(sigText);
  } catch (e) {
    return `签名或公钥解码失败：${e.message}`;
  }
  if (!publicKey) return "发行公钥格式不对";
  if (!sig) return ".sig 格式不对";
  if (!publicKey.keyId.equals(sig.keyId)) return ".sig 不是这把发行公钥对应的私钥签的";
  const message = sig.prehashed ? createHash("blake2b512").update(data).digest() : data;
  if (!verify(null, message, publicKey.key, sig.signature)) return ".sig 与文件内容对不上";
  const signed = Buffer.concat([sig.signature, sig.trustedComment]);
  if (!verify(null, signed, publicKey.key, sig.global)) return ".sig 的可信注释签名无效";
  return null;
}
