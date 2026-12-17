import type { SkillRow } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";

export interface SkillInfo {
  /** 本地单调递增序号（首次录入分配）。 */
  id?: number;
  /** 本地稳定标识（UUID v4）。 */
  uuid?: string;
  name: string;
  /** 用户自定义显示名；为空时回退到 `name`。 */
  custom_name?: string;
  description: string;
  version: string;
  enabled: boolean;
  is_builtin: boolean;
  source_path: string;
  /** 首次录入时间（毫秒）。 */
  created_at?: number;
  /** 内容修改时间（毫秒，dir_hash 变化时刷新）。 */
  updated_at?: number;
  /** 整个 skill 目录内容的 sha256。 */
  dir_hash?: string;
  installed_at: number;
  last_used_at: number | null;
  use_count: number;
  uid?: string;
  slug?: string;
  source?: string;
  /** sidecar 上一轮扫描的解析失败原因（`<code>: <message>`）；非空时该 Skill 暂不可用。 */
  sync_error?: string;
  /** 作用域类型；插件携带的 Skill 为 `plugin`。 */
  scope_type?: string;
  /** `scope_type === "plugin"` 时为所属插件 id。 */
  scope_id?: string;
  /** `source === "enterprise_managed"`（sealed 企业安装）才有：企业安装记录 uuid，卸载走它。 */
  enterprise_installation_uuid?: string;
  /** `source === "enterprise_managed"` 才有：企业 Skill uuid。 */
  enterprise_skill_uuid?: string;
  /**
   * 宿主按 skill_ability_link 派生的携带方（CLI / MCP）；不改 `source`，仍可卸载。
   * 与生成的 `SkillRow.carrier` 对齐（宿主声明为字符串）；只有 `SkillCarrier` 取值
   * 会被 `skillBadgeKey` 识别，其余取值回退到来源徽标。
   */
  carrier?: SkillRow["carrier"];
}

/** 携带方取值；同时有两种关联时宿主取数组靠前的一个，前端按同一顺序兜底。 */
export const SKILL_CARRIER_PRIORITY = ["cli", "mcp"] as const;
export type SkillCarrier = (typeof SKILL_CARRIER_PRIORITY)[number];

/**
 * 卸载已发布企业 Skill 时用户的选择：`keep` 仅本机移除（企业记录与其他成员的安装保留）；
 * `delete` 同时删除企业 Skill（所有成员一并卸载）。与宿主 `SkillUninstallRequest.enterprise_action` 对齐。
 */
export type EnterpriseUninstallAction = "keep" | "delete";

/** 该行是否因 SKILL.md 解析失败而暂不可用（目录在、sidecar 没加载）。 */
export function skillIsUnavailable(skill: Pick<SkillInfo, "sync_error">): boolean {
  return Boolean(skill.sync_error && skill.sync_error.trim().length > 0);
}

/** 插件 Skill 的名字前缀（sidecar 约定 `plugin.<pluginId>`）。 */
const PLUGIN_SKILL_NAME_PREFIX = "plugin.";
/** 插件携带的 Skill 的作用域类型；与 sidecar `python/app/skills/loader.py::_scan_plugin_skills` 写入的 `scope_type` 取值一致。 */
const SKILL_SCOPE_TYPE_PLUGIN = "plugin";
/** `sync_error` 形如 `<code>: <message>`，取前缀的原因码。 */
const SYNC_ERROR_CODE_SEPARATOR = ":";

/** `sync_error` 里的原因码；没有不可用原因时为空串。 */
export function skillSyncErrorCode(skill: Pick<SkillInfo, "sync_error">): string {
  const raw = skill.sync_error?.trim() ?? "";
  return raw.split(SYNC_ERROR_CODE_SEPARATOR, 1)[0].trim();
}

/**
 * 不可用是因为所属插件未启用时，返回插件 id（用来跳到插件页定位）；否则 `null`。
 * 优先用宿主记下的 `scope_id`，老行缺字段时按名字约定 `plugin.<pluginId>` 反推。
 */
export function skillDisabledPluginId(
  skill: Pick<SkillInfo, "name" | "sync_error" | "scope_type" | "scope_id">,
): string | null {
  if (skillSyncErrorCode(skill) !== ERROR_CODE.SKILL_PLUGIN_DISABLED) return null;
  if (skill.scope_type === SKILL_SCOPE_TYPE_PLUGIN && skill.scope_id) return skill.scope_id;
  if (skill.name.startsWith(PLUGIN_SKILL_NAME_PREFIX)) {
    return skill.name.slice(PLUGIN_SKILL_NAME_PREFIX.length) || null;
  }
  return null;
}

/** 列表 / 详情标题优先显示 custom_name，回退到原 name。 */
export function skillDisplayName(skill: Pick<SkillInfo, "name" | "custom_name">): string {
  const custom = skill.custom_name?.trim();
  return custom && custom.length > 0 ? custom : skill.name;
}

/** Skill 来源规范键，用于统一徽标与 i18n（`source.<key>`）。 */
export type SkillSourceKey =
  | "agent"
  | "builtin"
  | "marketplace"
  | "thirdparty"
  | "upload"
  | "enterprise_managed"
  | "plugin";

/**
 * `source` 是来源事实，优先级高于历史兼容字段 `is_builtin`。旧版本曾把
 * 第三方记录错误同步成 `is_builtin=true`，不能因此覆盖其安装来源。
 */
export function skillSourceKey(skill: Pick<SkillInfo, "source" | "is_builtin">): SkillSourceKey {
  if (
    skill.source === "builtin" ||
    skill.source === "marketplace" ||
    skill.source === "thirdparty" ||
    skill.source === "upload" ||
    skill.source === "enterprise_managed" ||
    skill.source === "plugin"
  ) {
    return skill.source;
  }
  if (skill.source === "agent" || skill.source === "local") return "agent";
  if (skill.is_builtin) return "builtin";
  return "agent";
}

/** 徽标键：来源键之外再加携带方（`source.cli` / `source.mcp`）。 */
export type SkillBadgeKey = SkillSourceKey | SkillCarrier;

/** 携带方只盖过这些「本机落地」来源；插件、内置、市场、第三方、企业仍显示原来源。 */
const CARRIER_OVERRIDABLE_SOURCES: ReadonlySet<SkillSourceKey> = new Set(["upload", "agent"]);

/**
 * 卡片 / 详情的来源徽标：优先级在 plugin 之后、upload 之前显示携带方。
 * 只影响展示；发布、卸载等判定继续用 `skillSourceKey`。
 */
export function skillBadgeKey(
  skill: Pick<SkillInfo, "source" | "is_builtin" | "carrier">,
): SkillBadgeKey {
  const source = skillSourceKey(skill);
  const carrier = SKILL_CARRIER_PRIORITY.find((item) => item === skill.carrier);
  return carrier && CARRIER_OVERRIDABLE_SOURCES.has(source) ? carrier : source;
}

export function skillIsBuiltin(skill: Pick<SkillInfo, "source" | "is_builtin">): boolean {
  return skillSourceKey(skill) === "builtin";
}

/** 插件携带的 Skill 跟随插件生命周期，不能作为独立 Skill 卸载。 */
export function skillCanUninstall(skill: Pick<SkillInfo, "source" | "is_builtin">): boolean {
  const source = skillSourceKey(skill);
  return source !== "builtin" && source !== "plugin";
}

/**
 * sealed 企业安装本机没有正文也没有目录：不能编辑、不能改自定义名、不能开关
 * （启用状态由企业安装记录决定），只能查看名片与卸载。
 */
export function skillIsEnterpriseManaged(skill: Pick<SkillInfo, "source" | "is_builtin">): boolean {
  return skillSourceKey(skill) === "enterprise_managed";
}

export interface MarketplaceItem {
  uid: string;
  slug: string;
  name: string;
  description: string;
  scope_type: string;
  owner_name: string;
  category: string;
  tags: string[];
  icon_url: string;
  latest_hash: string;
  visibility: string;
  install_count: number;
}

export interface MarketplaceResult {
  items: MarketplaceItem[];
  page: number;
  total: number;
  pages: number;
}
