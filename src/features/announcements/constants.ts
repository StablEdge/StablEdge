/**
 * 公告功能的偏好键与文案常量（单一来源）。
 *
 * 偏好键经 `useUiPreferences`（DB-backed KV）读写，沿用
 * `components/Layout/layoutPrefs.ts` 的 `PREF_KEY_*` 命名惯例；业务模块
 * 一律引用本文件，禁止内联字面量（见 `docs/工程化强制性要求.md` §1.2）。
 */

/** 首次安装时记录的版本号——用于区分"全新安装"与"老用户更新"两条路径。 */
export const PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION = "announce.firstInstallVersion";
/** 首次安装时间（ISO 字符串）——审计 / 未来按时间过滤的形状预留。 */
export const PREF_KEY_ANNOUNCE_FIRST_INSTALL_AT = "announce.firstInstallAt";
/** 用户已读到的最高版本号——严格高于它的公告才计入未读。 */
export const PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION = "announce.lastSeenVersion";

/** 未读红点的最大展示数字，超出显示为 `N+`。 */
export const ANNOUNCEMENT_UNREAD_MAX = 9;
