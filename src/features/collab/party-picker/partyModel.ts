/**
 * PartyPicker 的纯函数层：候选人（Party）的统一形状、显示名与副标题规则、排除、本地过滤、
 * 键盘高亮移动。不碰 i18n 与网络，便于单测。
 *
 * 规则（三处选人统一，见 docs/messaging/ui.md 第三节）：
 * - 显示名：真名 > 昵称 > 用户名（目录里的同事，规则见 `entities/person`）；本地候选用调用方给的名字。
 * - 搜索：显示名、副标题和三种名字（候选自己带的 keywords）任意一个命中即可（Q-315）。
 * - 副标题：只用 org_hint。UB 还没下发 org_hint，先映射 department_name；没有就不显示，
 *   不再拿 `@username` 兜底。
 */
import {
  colleagueDisplayName,
  colleagueSearchNames,
  type ColleagueBrief,
} from "../../../components/Chat/colleagueMentions";
import { namesMatch } from "../../../entities/person";
import { PARTY_UNGROUPED_KEY } from "./constants";

export interface Party {
  /** 列表里的唯一键：有 user_uuid 用 user_uuid，否则用 username（只有 @ 输入框会遇到）。 */
  id: string;
  /** UB 用户 uuid；按人投递的场景只接受非空值。 */
  user_uuid: string;
  name: string;
  /** 副标题（org_hint），没有时为 null。 */
  subtitle: string | null;
  avatar_url: string | null;
  /** 本地过滤额外匹配的字段（用户名、昵称等），不显示。 */
  keywords?: readonly string[];
}

/** 本地候选（如 IM 窗合并的联系人）的最小输入形状。 */
export interface PartyLike {
  user_uuid: string;
  name: string;
  /** 部门；作为 org_hint 的映射来源。 */
  department?: string | null;
  avatar_url?: string | null;
  /** 参与搜索的三种名字；没有时只按 `name` 搜。 */
  search_names?: readonly string[];
}

/** 排除规则：排除自己、排除指定人（按 user_uuid 或 id）。 */
export interface PartyExclusion {
  excludeSelf?: boolean;
  selfUuid?: string | null;
  excludeIds?: readonly string[];
}

function trimmed(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

/** org_hint：UB 下发前先映射 department_name。 */
export function colleagueOrgHint(c: Pick<ColleagueBrief, "department_name">): string | null {
  return trimmed(c.department_name);
}

export function colleagueName(c: ColleagueBrief): string {
  return colleagueDisplayName(c);
}

export function partyFromColleague(c: ColleagueBrief): Party {
  return {
    id: c.user_uuid || c.username,
    user_uuid: c.user_uuid,
    name: colleagueName(c),
    subtitle: colleagueOrgHint(c),
    avatar_url: trimmed(c.avatar_url),
    keywords: colleagueSearchNames(c),
  };
}

export function partyFromLocal(p: PartyLike): Party {
  return {
    id: p.user_uuid,
    user_uuid: p.user_uuid,
    name: p.name,
    subtitle: trimmed(p.department),
    avatar_url: trimmed(p.avatar_url),
    keywords: p.search_names,
  };
}

/** 只留可以按人投递的候选（带 user_uuid）。 */
export function deliverableParties(parties: readonly Party[]): Party[] {
  return parties.filter((p) => p.user_uuid.length > 0);
}

export function applyExclusion(parties: readonly Party[], rule: PartyExclusion): Party[] {
  const excluded = new Set(rule.excludeIds ?? []);
  const self = rule.excludeSelf ? trimmed(rule.selfUuid) : null;
  if (self) excluded.add(self);
  if (excluded.size === 0) return [...parties];
  return parties.filter((p) => !excluded.has(p.id) && !excluded.has(p.user_uuid));
}

/** 本地过滤：不区分大小写，匹配显示名、副标题与额外关键字。 */
export function filterParties(parties: readonly Party[], keyword: string): Party[] {
  if (!keyword.trim()) return [...parties];
  return parties.filter((p) =>
    namesMatch([p.name, p.subtitle ?? "", ...(p.keywords ?? [])], keyword),
  );
}

/** 键盘移动高亮：到头循环；列表为空时为 -1。 */
export function moveActive(current: number, delta: number, count: number): number {
  if (count === 0) return -1;
  if (current < 0) return delta > 0 ? 0 : count - 1;
  return (current + delta + count) % count;
}

/** 候选行的 DOM id（搜索框 aria-activedescendant 与键盘滚动用）。 */
export function partyOptionDomId(prefix: string, index: number): string {
  return `${prefix}-opt-${index}`;
}

/** 按部门分组后的一组：department 为 null 表示「未分组」。 */
export interface PartyGroup {
  key: string;
  department: string | null;
  parties: Party[];
}

/**
 * 按部门分组（groupByOrg）：部门取 subtitle（即 department_name，trim 后）。
 * 组顺序：有部门的按名称 localeCompare 升序，「未分组」恒在最后；组内保持原顺序（远端返回序）。
 */
export function groupPartiesByOrg(parties: readonly Party[]): PartyGroup[] {
  const named = new Map<string, Party[]>();
  const ungrouped: Party[] = [];
  for (const party of parties) {
    const department = trimmed(party.subtitle);
    if (!department) {
      ungrouped.push(party);
      continue;
    }
    const list = named.get(department) ?? [];
    list.push(party);
    named.set(department, list);
  }
  const groups: PartyGroup[] = [...named.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([department, list]) => ({ key: department, department, parties: list }));
  if (ungrouped.length > 0) {
    groups.push({ key: PARTY_UNGROUPED_KEY, department: null, parties: ungrouped });
  }
  return groups;
}

/** 分组后的展示顺序（键盘高亮按这个顺序走，序号全局连续）。 */
export function flattenPartyGroups(groups: readonly PartyGroup[]): Party[] {
  return groups.flatMap((group) => group.parties);
}

/** 高亮越界（列表变短）时夹回范围内。 */
export function clampActive(current: number, count: number): number {
  if (count === 0) return -1;
  return Math.min(Math.max(current, 0), count - 1);
}
