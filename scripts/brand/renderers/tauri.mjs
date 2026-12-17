// tauri 叠加配置渲染器：只写和 tauri.conf.json 不同、且在允许清单里的字段（实现契约 §3）。
// 默认品牌渲染结果是 `{}`。主窗口标题不走叠加（app.windows 是数组，合并会整个替换），
// 由宿主运行时 brand::apply_window_title 处理。
// 叠加里的路径相对 src-tauri（tauri-cli 以 src-tauri 为当前目录解析 bundle 路径）；JSON 不能写注释，
// 所以这个生成物没有文件头，生成来源见 docs/品牌配置.md。
import fs from "node:fs";
import path from "node:path";

import {
  BUNDLE_ICON_FILES,
  GENERATED,
  JSON_INDENT,
  NSIS_BMP_SIZE,
  TAURI_CONF,
  TAURI_DIR,
  UPDATER_MODE,
} from "../constants.mjs";
import { resolveBrandPath } from "../load.mjs";
import { bmpSize, isIco } from "../images.mjs";

/** brand.json 与 tauri bundle 同名的文字字段。 */
const TEXT_FIELDS = Object.freeze(["publisher", "copyright", "shortDescription"]);
const POSIX_SEP = "/";

const toTauriPath = (repoRoot, absolute) =>
  path.relative(path.join(repoRoot, TAURI_DIR), absolute).split(path.sep).join(POSIX_SEP);

function readBaseConfig(repoRoot) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, TAURI_CONF), "utf8"));
}

function checkBmp(file, key) {
  const expected = NSIS_BMP_SIZE[key];
  const size = bmpSize(fs.readFileSync(file));
  if (!size) throw new Error(`installer.nsis.${key}：必须是 BMP 文件（${path.basename(file)}）`);
  if (size.width !== expected.width || size.height !== expected.height) {
    throw new Error(
      `installer.nsis.${key}：尺寸必须是 ${expected.width}×${expected.height}，` +
        `实际 ${size.width}×${size.height}`,
    );
  }
}

function checkIco(file) {
  if (!isIco(fs.readFileSync(file))) {
    throw new Error(`installer.nsis.installerIcon：必须是 .ico 文件（${path.basename(file)}）`);
  }
}

function nsisOverlay(brand, repoRoot) {
  const nsis = {};
  for (const [key, value] of Object.entries(brand.installer.nsis)) {
    if (value === null) continue;
    const file = resolveBrandPath(brand, value);
    if (NSIS_BMP_SIZE[key]) checkBmp(file, key);
    else checkIco(file);
    nsis[key] = toTauriPath(repoRoot, file);
  }
  return nsis;
}

/** 生成叠加对象（不含序列化），供 check-brand 复用。 */
export function buildOverlay(brand, repoRoot) {
  const base = readBaseConfig(repoRoot).bundle ?? {};
  const bundle = {};
  for (const key of TEXT_FIELDS) {
    const value = brand[key];
    if (value !== "" && value !== (base[key] ?? "")) bundle[key] = value;
  }
  if (brand.icons.dir !== null) {
    const dir = resolveBrandPath(brand, brand.icons.dir);
    bundle.icon = BUNDLE_ICON_FILES.map((name) => toTauriPath(repoRoot, path.join(dir, name)));
  }
  const nsis = nsisOverlay(brand, repoRoot);
  if (Object.keys(nsis).length > 0) bundle.windows = { nsis };
  if (brand.updater.mode === UPDATER_MODE.DISABLED) bundle.createUpdaterArtifacts = false;
  return Object.keys(bundle).length > 0 ? { bundle } : {};
}

export function render(brand, ctx) {
  const overlay = buildOverlay(brand, ctx.repoRoot);
  return [
    {
      path: GENERATED.TAURI_OVERLAY,
      content: `${JSON.stringify(overlay, null, JSON_INDENT)}\n`,
    },
  ];
}
