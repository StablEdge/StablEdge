/**
 * 桌面更新策略接口（DAB `/updates/policy`）的契约常量。
 * 放量口径是和管理端约定好的：改任何一项，已经放量到的设备集合都会变。
 * 契约 v1.1（2026-11-14 与 DAB 定稿）写在 DAB 仓库的 `docs/api/desktop-updates.md`，两边单测用同一组对照值。
 */

import { IS_ME_BUILD } from "../platform/buildFlavor";

/** 放量比例下限：一台设备都不放。 */
export const ROLLOUT_PERCENT_NONE = 0;

/** 放量比例上限：不限。服务端没给这个字段时也按它处理，等于加字段之前的行为。 */
export const ROLLOUT_PERCENT_FULL = 100;

/** 设备按哈希分到 0～99 号桶，桶号小于放量比例就算轮到。 */
export const ROLLOUT_BUCKET_COUNT = 100;

export const ROLLOUT_HASH_ALGORITHM = "SHA-256";

/** 哈希输入是「设备 id + 分隔符 + 目标版本号」；带上版本号，免得同一批设备每次都最先拿到新版。 */
export const ROLLOUT_KEY_SEPARATOR = ":";

/**
 * 这一版怎么交到用户手里（策略字段 `update_mode`）。`notify` 是服务端留的开关：
 * 某个系统上应用内安装出了问题时，不用发新客户端就能改成只提示，这时更新清单不再下发安装包。
 */
export const UPDATE_MODE = {
  /** 应用内下载安装；服务端没给这个字段或给了不认识的值时也按它处理。 */
  IN_APP: "in_app",
  /** 只提示有新版本，引导用户去下载页手动安装。 */
  NOTIFY: "notify",
} as const;

export type UpdateMode = (typeof UPDATE_MODE)[keyof typeof UPDATE_MODE];

/**
 * 更新通道。同一个值既填进策略接口的 `target`，也替换 Tauri 更新清单地址里的 `{{target}}`，
 * 两边必须一致（DAB `/manifest/{target}/…` 只按路径里的这一段选包）。
 */
export const UPDATE_TARGET = {
  WINDOWS_10: "windows-10",
  WINDOWS_11: "windows-11",
  MACOS: "macos",
  LINUX: "linux",
} as const;

/**
 * 更新清单是不是静态文件（Me：GitHub Releases 的 `latest.json`）。静态清单里一个通道键只能挂一个包，
 * 通道要按架构 / 安装包类型再分一层，见 `updateTarget.ts` 的 `staticManifestTarget`。
 */
export const STATIC_UPDATE_MANIFEST = IS_ME_BUILD;

/**
 * Me 静态 `latest.json` 的全部平台键（出包合成清单、Linux 片段测试都以这份为准）。
 * 客户端按 `staticManifestTarget` 算出的键必须落在这里面，单测逐个核对。
 */
export const STATIC_MANIFEST_TARGET = {
  WINDOWS_11: "windows-11",
  WINDOWS_10: "windows-10",
  MACOS_AARCH64: "macos-aarch64",
  MACOS_X86_64: "macos-x86_64",
  LINUX_DEB: "linux-deb",
  LINUX_RPM: "linux-rpm",
} as const;

/**
 * 宿主取不到安装包类型（dev 构建等）时通道里的占位。清单里没有这个键：插件报找不到平台，
 * Me 按「没有更新」处理（见 `platform/updater.ts`），不会装错包。
 */
export const UNKNOWN_BUNDLE_TYPE = "unknown";

/**
 * Linux 的通道由宿主按本机的包类型给（`linux-deb` / `linux-rpm`）；宿主答不上来（不是主窗口、
 * 查询失败）时用这个，更新服务器对它一律答没有更新。`UPDATE_TARGET.LINUX` 只是算出这个之前的中间值。
 */
export const LINUX_UNKNOWN_UPDATE_TARGET = "linux-unknown";

/** Linux 通道都以 `linux-` 开头（`linux-deb` / `linux-rpm` / `linux-unknown`）。 */
export const LINUX_UPDATE_TARGET_PREFIX = `${UPDATE_TARGET.LINUX}-`;

/** 策略接口的 `revision` 参数：Linux 包的修订号，认不出包类型时不带。 */
export const POLICY_REVISION_PARAM = "revision";

/** 策略接口 `os_version` 参数：Windows 大版本号，和通道一一对应。 */
export const WINDOWS_OS_VERSION = {
  WINDOWS_10: "10",
  WINDOWS_11: "11",
} as const;

export const UPDATE_ARCH = {
  X86_64: "x86_64",
  AARCH64: "aarch64",
} as const;

/** `app_version_info.platform` 的前缀，形如 `windows-x86_64` / `darwin-aarch64`。 */
export const PLATFORM_PREFIX = {
  WINDOWS: "windows",
  DARWIN: "darwin",
  MACOS: "macos",
} as const;

/**
 * Windows 11 的第一个 build（21H2）。低于它的是 Windows 10，走 `windows-10` 通道。
 * 和宿主 `diag::constants::WINDOWS_11_FIRST_BUILD` 是同一个值。
 */
export const WINDOWS_11_MIN_BUILD = 22000;

/** `app_version_info.os_version` 在 Windows 上形如 `10.0.22631.4317`：按点分段，第三段是 build。 */
export const OS_VERSION_SEPARATOR = ".";
export const OS_VERSION_BUILD_INDEX = 2;

/**
 * 只提示模式下打开的下载页，用户确认的正式地址（待问清单 Q-175）。策略接口不下发地址，
 * 固定用这一个。安装器外壳里也有一个下载页地址（`installer/src/commands.rs` 的
 * `LINK_DOWNLOAD`），两处应当指向同一个页面。
 */
export const TEAM_DOWNLOAD_PAGE_URL = "https://stabledge.com/download";

/** Me 没有官网下载页，指向开源仓库的最新发行页（Q-531，用户 12-14 定）。 */
export const ME_DOWNLOAD_PAGE_URL = "https://github.com/stabledge/stabledge/releases/latest";

/**
 * Me 的更新策略：和 latest.json 一起发布的静态文件（维护者 12-16 代定）。按顺序试，第一个读到的为准：
 * 先是 GitHub 最新 Release 的附件，连不上、404 或坏文件就静默试国内备用地址 stabledge.cn（预填，
 * 用户 12-17 Q-611 定 GitHub 优先）。顺序和 tauri.me.conf.json 的 updater.endpoints 一致。
 * 升级测试包由 build-me 按 --extra-config 里的清单地址注入同目录的 update-policy.json（只用这一个）；
 * 正式包 build-me 会清掉这个变量，只用这里的地址。
 */
export const ME_UPDATE_POLICY_URLS: readonly string[] = [
  "https://github.com/stabledge/stabledge/releases/latest/download/update-policy.json",
  "https://stabledge.cn/me/update-policy.json",
];

const ME_POLICY_URL_OVERRIDE = import.meta.env.VITE_STABLEDGE_ME_UPDATE_POLICY_URL?.trim();

/** 读静态策略的地址（按顺序试）；团队版走 DAB 接口，为 null。 */
export const STATIC_UPDATE_POLICY_URLS: readonly string[] | null = IS_ME_BUILD
  ? ME_POLICY_URL_OVERRIDE
    ? [ME_POLICY_URL_OVERRIDE]
    : ME_UPDATE_POLICY_URLS
  : null;

/** 静态策略里 `download_site_url` 只认这几个主机（只收 https）；其余按没给处理。 */
export const STATIC_POLICY_DOWNLOAD_HOSTS: readonly string[] = [
  "github.com",
  "stabledge.com",
  "www.stabledge.com",
  "stabledge.cn",
  "www.stabledge.cn",
];

/** 静态策略文件的大小上限：正常不到 4 KB，超过就当坏文件。 */
export const STATIC_POLICY_MAX_BYTES = 64 * 1024;

/** 读静态策略最多跟几跳：GitHub 的 latest/download 实测两跳 302。 */
export const STATIC_POLICY_MAX_REDIRECTS = 5;

export const STATIC_POLICY_TIMEOUT_MS = 15_000;

/** 按品牌取下载页：团队版不变，Me 用发行页。桌面 r3 §12 会把它挪进出包按渠道注入的数据。 */
export const UPDATE_DOWNLOAD_PAGE_URL = IS_ME_BUILD ? ME_DOWNLOAD_PAGE_URL : TEAM_DOWNLOAD_PAGE_URL;
