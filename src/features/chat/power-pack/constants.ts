/**
 * 功力包（Power Pack）前端常量：成员种类、marker、chip 属性、发送上限、i18n 前缀。
 *
 * 成员种类、成员 / 名字上限与宿主 `commands/power_pack/codes.rs` 同值；每条消息包数与 sidecar
 * `pack_contracts.py` 同值，改动时三端同步。
 */

/** 成员种类（宿主白名单）。本地知识库、参考文件留到 0.4.6。 */
export const PACK_MEMBER_KIND = {
  SKILL: "skill",
  SKILL_BUNDLE: "skill_bundle",
  PLUGIN: "plugin",
  MCP_SERVER: "mcp_server",
  MCP_TOOL: "mcp_tool",
  CLI: "cli",
  KB_FOLDER: "kb_folder",
} as const;
export type PackMemberKind = (typeof PACK_MEMBER_KIND)[keyof typeof PACK_MEMBER_KIND];
export const PACK_MEMBER_KINDS: readonly PackMemberKind[] = Object.values(PACK_MEMBER_KIND);

/** 单包成员上限（宿主 `MEMBER_LIMIT`）。 */
export const PACK_MEMBER_LIMIT = 12;
/** 包名上限（字符，宿主 `NAME_MAX_CHARS`）。 */
export const PACK_NAME_MAX_CHARS = 40;
export const PACK_DESCRIPTION_MAX_CHARS = 200;
/** 一条消息最多召唤几个包（sidecar `PACKS_PER_MESSAGE_MAX`）；多出的 chip 不展开、不下发。 */
export const PACKS_PER_MESSAGE_MAX = 4;
/**
 * 展开后 `explicit_capabilities` 的总数上限（前端预算，用户直接点名的先占位）：4 个包各 12 项时
 * 不至于把 foot 撑满。
 */
export const PACK_CAPABILITIES_MAX = 16;

/** 单包下发的 Skill 名上限（合集展开后），sidecar `PACK_SKILLS_MAX` 同值；超出的不下发。 */
export const PACK_WIRE_SKILLS_MAX = 64;

/** 来源：自己建的 / 导入的（宿主 `PACK_SOURCE_*`）。 */
export const PACK_SOURCE_USER = "user";
export const PACK_SOURCE_IMPORTED = "imported";

/** 消息文本里的 marker：`<pack:["名字","pack-id"]>`。 */
export const PACK_MARKER_TAG = "pack";
export const PACK_MARKER_SPLIT_SOURCE = `<${PACK_MARKER_TAG}:[^>]+>`;
export const PACK_MARKER_RE = new RegExp(`^${PACK_MARKER_SPLIT_SOURCE}$`);
/** chip 上承载 `{id,name}` JSON 的属性。 */
export const PACK_REF_DATA_ATTR = "data-pack-ref";
/** 用户段 metadata 里记下发送时的包 chip（回填时只还原这里列过的 marker）。 */
export const META_EXPLICIT_PACKS = "explicitPacks";
/** 在 `ChipHints.capabilities` 里代表包的键前缀（`pack:<id>`），与能力键共用一张表。 */
export const PACK_HINT_KEY_PREFIX = `${PACK_MARKER_TAG}:`;

/** 「/」菜单过滤词前缀：`pack:周报` 只看功力包。 */
export const PACK_QUERY_PREFIX = "pack";

/** 包列表快照的有效期（同技能快照）。 */
export const PACK_SNAPSHOT_TTL_MS = 30_000;

/** i18n（skills 命名空间）。 */
export const PACK_I18N = "powerPack.";
export const PACK_I18N_ERROR = `${PACK_I18N}errors.`;
export const PACK_I18N_KIND = `${PACK_I18N}kind.`;
