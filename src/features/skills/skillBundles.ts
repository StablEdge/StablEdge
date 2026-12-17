import type { SkillBundleSummary } from "../../platform/skillInstall";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import {
  BUNDLE_KIND,
  BUNDLE_SUBTITLE_KEY,
  BUNDLE_TOGGLE_SKIPPED_SOURCES,
  BUNDLE_UNINSTALL_KEEP_SOURCES,
  type BundleKind,
} from "./skillBundleConstants";

/** 一个合集及其在已装载列表里找得到的成员（按合集里的成员顺序）。 */
export interface LoadedSkillBundle {
  bundle: SkillBundleSummary;
  members: SkillInfo[];
}

export interface PartitionedSkills {
  bundles: LoadedSkillBundle[];
  /** 不属于任何合集的散装 Skill，保持原顺序。 */
  loose: SkillInfo[];
}

/**
 * 把已装载 Skill 分成合集和散装。成员按 `skillUuid` 匹配，没有 uuid 时退回 `skillName`；
 * 一个成员都找不到的合集不显示（宿主还没同步完，或成员已被单独卸载）。
 */
export function partitionSkillBundles(
  skills: readonly SkillInfo[],
  bundles: readonly SkillBundleSummary[],
): PartitionedSkills {
  const byUuid = new Map<string, SkillInfo>();
  const byName = new Map<string, SkillInfo>();
  for (const skill of skills) {
    if (skill.uuid) byUuid.set(skill.uuid, skill);
    byName.set(skill.name, skill);
  }
  const claimed = new Set<SkillInfo>();
  const out: LoadedSkillBundle[] = [];
  for (const bundle of bundles) {
    const members: SkillInfo[] = [];
    for (const member of bundle.members) {
      const skill = byUuid.get(member.skillUuid) ?? byName.get(member.skillName);
      if (!skill || claimed.has(skill)) continue;
      claimed.add(skill);
      members.push(skill);
    }
    if (members.length > 0) out.push({ bundle, members });
  }
  return { bundles: out, loose: skills.filter((skill) => !claimed.has(skill)) };
}

/**
 * #6 启用计数；整组停用后单独启用某个成员时为「部分启用」。只数整组启停管得到的成员：
 * 企业下行的启用归企业安装记录，不计入（与宿主 `BUNDLE_TOGGLE_SKIPPED_SOURCES` 同口径）。
 */
export function bundleEnabledState(members: readonly Pick<SkillInfo, "enabled" | "source">[]): {
  enabled: number;
  total: number;
  partial: boolean;
  allEnabled: boolean;
} {
  const toggleable = members.filter(
    (member) => !BUNDLE_TOGGLE_SKIPPED_SOURCES.has(member.source ?? ""),
  );
  const total = toggleable.length;
  const enabled = toggleable.filter((member) => member.enabled).length;
  return { enabled, total, partial: enabled > 0 && enabled < total, allEnabled: enabled === total };
}

/**
 * 能否归进合集（多选、右键、拖拽）：任何来源都行，只要有 uuid（宿主按 uuid 归类）。
 * 「能不能删」是另一回事，见 {@link skillRemovedWithBundle}。
 */
export function skillCanJoinBundle(skill: Pick<SkillInfo, "uuid">): boolean {
  return Boolean(skill.uuid);
}

/**
 * 整组卸载时会不会删掉这个成员：只有用户自己装的才删；内置 / 插件 / 企业 / 市场 / 第三方
 * 只移出合集（与宿主 `plan_bundle_uninstall` 同口径；目录不在用户 Skill 目录下的宿主也只移出）。
 */
export function skillRemovedWithBundle(skill: Pick<SkillInfo, "is_builtin" | "source">): boolean {
  return !skill.is_builtin && !BUNDLE_UNINSTALL_KEEP_SOURCES.has(skill.source ?? "");
}

/** 一批 Skill 将离开的原合集（目标合集本身不算），按原合集分组。 */
export interface LeavingBundle {
  bundle: SkillBundleSummary;
  count: number;
  /** 离开后原合集没有成员了（宿主会删掉它）。 */
  emptied: boolean;
}

export function leavingBundles(
  skillUuids: readonly string[],
  bundles: readonly SkillBundleSummary[],
  targetBundleId: string | null,
): LeavingBundle[] {
  const wanted = new Set(skillUuids);
  const out: LeavingBundle[] = [];
  for (const bundle of bundles) {
    if (bundle.bundleId === targetBundleId) continue;
    const count = bundle.members.filter((member) => wanted.has(member.skillUuid)).length;
    if (count > 0) out.push({ bundle, count, emptied: count === bundle.members.length });
  }
  return out;
}

/** 这批 Skill 都在同一个合集里时返回该合集（「移出合集」用）。 */
export function commonBundleOf(
  skillUuids: readonly string[],
  bundles: readonly SkillBundleSummary[],
): SkillBundleSummary | null {
  if (skillUuids.length === 0) return null;
  const owner = bundles.find((bundle) =>
    bundle.members.some((member) => member.skillUuid === skillUuids[0]),
  );
  if (!owner) return null;
  const members = new Set(owner.members.map((member) => member.skillUuid));
  return skillUuids.every((uuid) => members.has(uuid)) ? owner : null;
}

export function isManualBundle(bundle: Pick<SkillBundleSummary, "kind">): boolean {
  return bundle.kind === BUNDLE_KIND.manual;
}

export function bundleSubtitleKey(kind: string): string {
  const known = Object.values(BUNDLE_KIND) as string[];
  return BUNDLE_SUBTITLE_KEY[(known.includes(kind) ? kind : BUNDLE_KIND.directory) as BundleKind];
}
