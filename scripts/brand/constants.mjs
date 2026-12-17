// 品牌配置（白标）的共享常量：生成器、门禁、release.mjs 都从这里取，不各写一份。
// 契约：.scratch-review/installer-brand/实现契约.md；说明文档：docs/品牌配置.md。

/** 指定品牌目录的环境变量；不设时用 DEFAULT_BRAND_DIR。 */
export const ENV_BRAND = "STABLEDGE_BRAND";
/** release.mjs 读取的 updater 地址变量；非默认品牌在 env 模式下不得指向我方域名。 */
export const ENV_UPDATER_ENDPOINT = "STABLEDGE_UPDATER_ENDPOINT";
/** 前端更新开关，与 release.mjs 写入 buildEnv 的变量同名。 */
export const ENV_FRONTEND_UPDATER = "VITE_STABLEDGE_UPDATER_ENABLED";

export const DEFAULT_BRAND_DIR = "brand/default";
export const BRAND_FILE = "brand.json";
export const SCHEMA_VERSION = 1;
export const DEFAULT_BRAND_ID = "default";

/** 0.4.6 身份层锁定值：任何一项和这里不同就报错退出（0.4.7 开放）。 */
export const LOCKED_IDENTITY = Object.freeze({
  identifier: "com.agent-desktop.app",
  productName: "StablEdge",
  deepLinkScheme: "stabledge",
  dataDirName: "StablEdge",
  runValueName: "StablEdge",
});
export const IDENTITY_LOCK_MESSAGE = "0.4.6 身份层锁定，0.4.7 开放";

/** Powered by 一行里固定署名的产品名。 */
export const POWERED_BY_NAME = "StablEdge";
/** 我方更新域名：非默认品牌的 updater 地址落在这些域名（含子域名）上就报错。 */
export const OFFICIAL_UPDATE_DOMAINS = Object.freeze(["stabledge.com", "stabledge.com"]);

export const UPDATER_MODE = Object.freeze({ ENV: "env", DISABLED: "disabled" });
export const UPDATER_MODES = Object.freeze(Object.values(UPDATER_MODE));
export const INSTALLER_THEMES = Object.freeze(["stabledge", "light", "dark", "plain"]);
export const DEFAULT_INSTALLER_THEME = "stabledge";
/** installer.logo 取这个值表示隐藏标志。 */
export const INSTALLER_LOGO_NONE = "none";
export const INSTALLER_COPY_LOCALES = Object.freeze(["zh-CN", "en-US"]);
export const INSTALLER_COPY_KEYS = Object.freeze(["welcomeTagline", "doneTagline"]);
export const COLOR_KEYS_REQUIRED = Object.freeze(["primary", "primaryHover"]);
export const COLOR_KEYS_OPTIONAL = Object.freeze(["darkPrimary", "darkPrimaryHover"]);
export const ORB_KEYS = Object.freeze([
  "hot",
  "bright",
  "mid",
  "deep",
  "cool",
  "voidLight",
  "voidDark",
]);
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
export const NSIS_IMAGE_KEYS = Object.freeze(["headerImage", "sidebarImage", "installerIcon"]);
export const DISPLAY_TEXT_KEYS = Object.freeze([
  "displayName",
  "publisher",
  "copyright",
  "shortDescription",
  "website",
  "supportEmail",
]);
export const LEGAL_LINK_KEYS = Object.freeze(["terms", "privacy", "download"]);

/** icons.dir 为 null 时沿用的图标目录（仓库相对）。 */
export const DEFAULT_ICONS_DIR = "src-tauri/icons";
/** tauri.conf.json 里 bundle.icon 的文件名，品牌图标目录必须提供同名的一套。 */
export const BUNDLE_ICON_FILES = Object.freeze([
  "32x32.png",
  "128x128.png",
  "128x128@2x.png",
  "icon.icns",
  "icon.ico",
]);
/** brand.ts 的 appIcon 取品牌图标目录里的这一张（启动失败页等显示层用）。 */
export const APP_ICON_FILE = "128x128.png";

/** 生成物里嵌入的单张图片上限（data URL 之前的原始字节）。 */
export const MAX_IMAGE_BYTES = 256 * 1024;
/** 嵌入 brand.ts 的许可协议全文上限。 */
export const MAX_LICENSE_BYTES = 256 * 1024;
/** NSIS MUI 图片规格：横幅 150×57、侧边 164×314，均为 BMP。 */
export const NSIS_BMP_SIZE = Object.freeze({
  headerImage: Object.freeze({ width: 150, height: 57 }),
  sidebarImage: Object.freeze({ width: 164, height: 314 }),
});

export const TAURI_CONF = "src-tauri/tauri.conf.json";
export const TAURI_DIR = "src-tauri";
/** 生成物路径（仓库相对，`/` 分隔）。 */
export const GENERATED = Object.freeze({
  TAURI_OVERLAY: "src-tauri/brand/tauri.brand.conf.json",
  APP_TS: "src/generated/brand.ts",
  HOST_RS: "src-tauri/src/brand/generated.rs",
});
export const GENERATED_NOTICE = "由 scripts/brand-apply.mjs 生成，勿手改";

/** 叠加配置允许出现的键路径（叶子），其余一律不许出现。 */
export const OVERLAY_ALLOWED_PATHS = Object.freeze([
  "bundle.publisher",
  "bundle.copyright",
  "bundle.shortDescription",
  "bundle.icon",
  "bundle.windows.nsis.headerImage",
  "bundle.windows.nsis.sidebarImage",
  "bundle.windows.nsis.installerIcon",
  "bundle.createUpdaterArtifacts",
]);
/** 叠加配置里明令禁止的键（出现在任意层级都算），check-brand 单独断言。 */
export const OVERLAY_FORBIDDEN_KEYS = Object.freeze([
  "installerHooks",
  "languages",
  "customLanguageFiles",
  "identifier",
  "productName",
  "mainBinaryName",
  "version",
  "plugins",
  "app",
]);

/** check-brand 合并快照：比对时把 version 换成这个占位值（理由见 check-brand.mjs）。 */
export const BASELINE_FILE = "scripts/fixtures/brand-baseline/tauri.merged.json";
export const BASELINE_VERSION_PLACEHOLDER = "<version: exempt>";
export const BASELINE_UPDATE_FLAG = "--write-baseline";
export const CHECK_FLAG = "--check";

/** check-brand-literals 的白名单目录：其中每个 *.json 声明 scope / skip / entries。 */
export const ALLOWLIST_DIR = "scripts/brand/allowlist";
/** 白名单条目的类别；display-default 是「默认品牌原值，非默认由 brand helper 覆盖」的显示名。 */
export const LITERAL_CATEGORIES = Object.freeze([
  "identity",
  "protocol",
  "external-client",
  "poweredBy",
  "asset",
  "test-fixture",
  "display-default",
]);
export const JSON_INDENT = 2;
