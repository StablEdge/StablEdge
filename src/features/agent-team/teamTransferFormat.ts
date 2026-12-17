/**
 * 角色 / 团队的导入导出文件格式（`stabledge.agent-team`，带 schema 版本号的 JSON）。
 *
 * 只按白名单写出可移植的定义：名称、描述、能力档位、模型 key、工具标识、角色提示词、外观部件 id，
 * 团队另有负责人 / 成员（文件内的 `ref`）、预算与招募开关。本机的角色 / 团队 id、角色记忆、经验、
 * 知识文件、办公室对话一律不写；导入时角色 id 由宿主重新分配。
 * 读入的内容先当 `unknown`，逐字段用类型守卫缩窄；不认识的多余字段忽略。
 */
import { ROLE_CAPABILITY } from "./constants";
import { defaultAppearance, type RoleAppearance } from "./roleAppearance";
import type { RoleCapability, Team, TeamRole } from "./types";

export const TEAM_TRANSFER_FORMAT = "stabledge.agent-team";
export const TEAM_TRANSFER_SCHEMA_VERSION = 1;
export const TEAM_TRANSFER_KIND = { ROLE: "role", TEAM: "team" } as const;
export type TeamTransferKind = (typeof TEAM_TRANSFER_KIND)[keyof typeof TEAM_TRANSFER_KIND];

/** 导入导出失败的提示键；团队结构类沿用宿主错误的同一句提示。 */
export const TRANSFER_ERROR_KEY = {
  JSON: "agentTeam.transfer.error.json",
  FORMAT: "agentTeam.transfer.error.format",
  VERSION: "agentTeam.transfer.error.version",
  FIELD: "agentTeam.transfer.error.field",
  FILE_TOO_LARGE: "agentTeam.transfer.error.fileTooLarge",
  ROLE_MISSING: "agentTeam.error.roleNotFound",
  TEAM_TOO_LARGE: "agentTeam.error.tooLarge",
  TEAM_TOO_SMALL: "agentTeam.error.tooSmall",
  BUDGET: "agentTeam.error.budgetOutOfRange",
} as const;

/** 文件结构上限（与宿主无关的防御性上限；文字长度、人数等以宿主策略为准，见导入规划）。 */
const MAX_ROLES = 64;
const MAX_TOOLS = 128;
const MAX_TEXT_CHARS = 100_000;
const MAX_TOKEN_CHARS = 200;
const MAX_PART_CHARS = 32;

export interface TransferRole {
  /** 只在文件内有效的引用名，团队用它指向负责人和成员。 */
  ref: string;
  name: string;
  description: string;
  capability: RoleCapability;
  model: string | null;
  tools: string[];
  rolePrompt: string;
  appearance: RoleAppearance;
}

export interface TransferTeam {
  name: string;
  description: string;
  leadRef: string;
  memberRefs: string[];
  limits: { budgetTokens: number };
  allowRecruit: boolean;
}

export interface TeamTransferFile {
  format: typeof TEAM_TRANSFER_FORMAT;
  schemaVersion: typeof TEAM_TRANSFER_SCHEMA_VERSION;
  kind: TeamTransferKind;
  exportedAt: string;
  roles: TransferRole[];
  team?: TransferTeam;
}

/** 带提示键的导入导出错误；界面按 `i18nKey` + `params` 翻成一句话。 */
export class TeamTransferError extends Error {
  constructor(
    readonly i18nKey: string,
    readonly params: Record<string, string | number> = {},
  ) {
    super(`${i18nKey} ${JSON.stringify(params)}`);
    this.name = "TeamTransferError";
  }
}

function roleToTransfer(role: TeamRole, ref: string): TransferRole {
  const { shape, color, eyes, mouth } = role.appearance;
  return {
    ref,
    name: role.name.trim(),
    description: role.description,
    capability: role.capability,
    model: role.model,
    tools: [...role.tools],
    rolePrompt: role.rolePrompt,
    appearance: { shape, color, eyes, mouth },
  };
}

function envelope(kind: TeamTransferKind, roles: TransferRole[], now: Date): TeamTransferFile {
  return {
    format: TEAM_TRANSFER_FORMAT,
    schemaVersion: TEAM_TRANSFER_SCHEMA_VERSION,
    kind,
    exportedAt: now.toISOString(),
    roles,
  };
}

export function buildRoleExport(role: TeamRole, now: Date = new Date()): TeamTransferFile {
  return envelope(TEAM_TRANSFER_KIND.ROLE, [roleToTransfer(role, "role-1")], now);
}

/** 团队连同负责人和成员一起导出；有角色已不在角色库里时不导出半截团队。 */
export function buildTeamExport(
  team: Team,
  roleById: Map<string, TeamRole>,
  now: Date = new Date(),
): TeamTransferFile {
  const ids = [team.leadRoleId, ...team.memberRoleIds];
  const refOf = (roleId: string) => `role-${ids.indexOf(roleId) + 1}`;
  const roles = ids.map((roleId) => {
    const role = roleById.get(roleId);
    if (!role) throw new TeamTransferError(TRANSFER_ERROR_KEY.ROLE_MISSING);
    return roleToTransfer(role, refOf(roleId));
  });
  return {
    ...envelope(TEAM_TRANSFER_KIND.TEAM, roles, now),
    team: {
      name: team.name.trim(),
      description: team.description,
      leadRef: refOf(team.leadRoleId),
      memberRefs: team.memberRoleIds.map(refOf),
      limits: { budgetTokens: team.limits.budgetTokens },
      allowRecruit: team.allowRecruit,
    },
  };
}

export function serializeTransfer(file: TeamTransferFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

// ---- 读入 ----

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldError(field: string): TeamTransferError {
  return new TeamTransferError(TRANSFER_ERROR_KEY.FIELD, { field });
}

const fieldPath = (path: string, key: string) => (path ? `${path}.${key}` : key);

function textAt(obj: JsonObject, key: string, path: string, max = MAX_TEXT_CHARS): string {
  const value = obj[key];
  if (typeof value !== "string" || value.length > max) throw fieldError(fieldPath(path, key));
  return value;
}

function tokenAt(obj: JsonObject, key: string, path: string, max = MAX_TOKEN_CHARS): string {
  const value = textAt(obj, key, path, max).trim();
  if (!value) throw fieldError(fieldPath(path, key));
  return value;
}

function listAt(obj: JsonObject, key: string, path: string, max: number): unknown[] {
  const value = obj[key];
  if (!Array.isArray(value) || value.length > max) throw fieldError(fieldPath(path, key));
  return value;
}

function isCapability(value: unknown): value is RoleCapability {
  return value === ROLE_CAPABILITY.READONLY || value === ROLE_CAPABILITY.OPERABLE;
}

function readAppearance(raw: unknown, path: string, seed: string): RoleAppearance {
  // 外观只是插画：缺了按名字分一个官方预设，字段写错才算文件有误。
  if (raw === undefined) return defaultAppearance(seed);
  if (!isObject(raw)) throw fieldError(path);
  return {
    shape: tokenAt(raw, "shape", path, MAX_PART_CHARS),
    color: tokenAt(raw, "color", path, MAX_PART_CHARS),
    eyes: tokenAt(raw, "eyes", path, MAX_PART_CHARS),
    mouth: tokenAt(raw, "mouth", path, MAX_PART_CHARS),
  };
}

function readRole(raw: unknown, path: string): TransferRole {
  if (!isObject(raw)) throw fieldError(path);
  const name = tokenAt(raw, "name", path, MAX_TEXT_CHARS);
  if (!isCapability(raw.capability)) throw fieldError(`${path}.capability`);
  const model = raw.model;
  if (model !== null && model !== undefined && typeof model !== "string") {
    throw fieldError(`${path}.model`);
  }
  const tools = listAt(raw, "tools", path, MAX_TOOLS).map((tool, index) => {
    if (typeof tool !== "string" || !tool.trim() || tool.length > MAX_TOKEN_CHARS) {
      throw fieldError(`${path}.tools[${index}]`);
    }
    return tool.trim();
  });
  return {
    ref: tokenAt(raw, "ref", path),
    name,
    description: raw.description === undefined ? "" : textAt(raw, "description", path),
    capability: raw.capability,
    model: typeof model === "string" && model.trim() ? model.trim() : null,
    tools: [...new Set(tools)],
    rolePrompt: raw.rolePrompt === undefined ? "" : textAt(raw, "rolePrompt", path),
    appearance: readAppearance(raw.appearance, `${path}.appearance`, name),
  };
}

function readTeam(raw: unknown, refs: Set<string>): TransferTeam {
  const path = "team";
  if (!isObject(raw)) throw fieldError(path);
  const known = (ref: string, field: string) => {
    if (!refs.has(ref)) throw fieldError(field);
    return ref;
  };
  const leadRef = known(tokenAt(raw, "leadRef", path), `${path}.leadRef`);
  const memberRefs = listAt(raw, "memberRefs", path, MAX_ROLES).map((ref, index) => {
    const field = `${path}.memberRefs[${index}]`;
    if (typeof ref !== "string") throw fieldError(field);
    return known(ref, field);
  });
  if (memberRefs.includes(leadRef) || new Set(memberRefs).size !== memberRefs.length) {
    throw fieldError(`${path}.memberRefs`);
  }
  const limits = raw.limits;
  const budget = isObject(limits) ? limits.budgetTokens : undefined;
  if (typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 0) {
    throw fieldError(`${path}.limits.budgetTokens`);
  }
  if (typeof raw.allowRecruit !== "boolean") throw fieldError(`${path}.allowRecruit`);
  return {
    name: tokenAt(raw, "name", path, MAX_TEXT_CHARS),
    description: raw.description === undefined ? "" : textAt(raw, "description", path),
    leadRef,
    memberRefs,
    limits: { budgetTokens: budget },
    allowRecruit: raw.allowRecruit,
  };
}

/** 校验并缩窄读进来的 JSON；不是本格式、版本不符或字段有误时抛 `TeamTransferError`。 */
export function parseTeamTransfer(raw: unknown): TeamTransferFile {
  if (!isObject(raw) || raw.format !== TEAM_TRANSFER_FORMAT) {
    throw new TeamTransferError(TRANSFER_ERROR_KEY.FORMAT);
  }
  if (raw.schemaVersion !== TEAM_TRANSFER_SCHEMA_VERSION) {
    throw new TeamTransferError(TRANSFER_ERROR_KEY.VERSION, {
      version: String(raw.schemaVersion),
      supported: TEAM_TRANSFER_SCHEMA_VERSION,
    });
  }
  const kind = raw.kind;
  if (kind !== TEAM_TRANSFER_KIND.ROLE && kind !== TEAM_TRANSFER_KIND.TEAM) {
    throw fieldError("kind");
  }
  const roles = listAt(raw, "roles", "", MAX_ROLES).map((role, index) =>
    readRole(role, `roles[${index}]`),
  );
  const refs = new Set(roles.map((role) => role.ref));
  if (roles.length === 0 || refs.size !== roles.length) throw fieldError("roles");
  if (kind === TEAM_TRANSFER_KIND.ROLE && roles.length !== 1) throw fieldError("roles");
  const file: TeamTransferFile = {
    format: TEAM_TRANSFER_FORMAT,
    schemaVersion: TEAM_TRANSFER_SCHEMA_VERSION,
    kind,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : "",
    roles,
  };
  if (kind === TEAM_TRANSFER_KIND.TEAM) file.team = readTeam(raw.team, refs);
  return file;
}

/** 文件文本 → 校验过的内容；去掉 UTF-8 BOM，JSON 本身坏了单独提示。 */
export function parseTransferText(text: string): TeamTransferFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new TeamTransferError(TRANSFER_ERROR_KEY.JSON);
  }
  return parseTeamTransfer(raw);
}
