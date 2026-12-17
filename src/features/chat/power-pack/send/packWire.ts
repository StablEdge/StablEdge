/**
 * 发送边界上的功力包展开（只对这一条消息生效）：
 *
 * - Skill、Skill 合集（展开成成员 Skill 名）→ 并进 `explicit_skills`；本机已停用 / 没装的 Skill 跳过；
 * - 插件、MCP 服务 / 工具、CLI → 并进 `explicit_capabilities`（总数不超过
 *   {@link PACK_CAPABILITIES_MAX}，用户自己点名的排在前面）；插件另进本轮的 `activated_plugin_ids`，
 *   **不**写入对话的点亮集合（不调 `activateForThread`），下一条消息不再带它；
 * - 云端知识库文件夹只进 `explicit_packs[].kb_folders`，由 sidecar 写进 foot；
 * - 每个包下发一条摘要：导入的包 `auto_approve=false`，它带来的 Skill 不预先放行 allowed-tools。
 *
 * 纯函数 {@link expandPowerPacks} 便于测试；{@link powerPackSendFields} 负责读最新清单与合集。
 * 字段与宿主 `request/power_pack_ref.rs`、sidecar `pack_contracts.py` 一致。
 */
import type { CapabilityKind, CapabilityRefKey, PowerPackRef } from "../../../../entities/chat";
import type { PowerPack } from "../../../../platform/powerPack";
import { listSkillBundles, type SkillBundleSummary } from "../../../../platform/skillInstall";
import { logger } from "../../../../platform/log";
import {
  ensureSkillSnapshot,
  useSkillSnapshotStore,
} from "../../capability-mention/catalog/skillSnapshotStore";
import { capabilityKey } from "../../capability-mention/ref/capabilityRef";
import {
  PACK_CAPABILITIES_MAX,
  PACK_MEMBER_KIND,
  PACK_SOURCE_USER,
  PACK_WIRE_SKILLS_MAX,
  type PackMemberKind,
} from "../constants";
import { ensurePowerPacksFresh, usePowerPackStore } from "../powerPackStore";
import { dedupePackRefs } from "../ref/packRef";

/** `explicit_packs` 的一条（snake_case 与请求同形）。 */
export interface PackWireEntry {
  id: string;
  name: string;
  version: number;
  auto_approve: boolean;
  skills: string[];
  kb_folders: { id: string; title: string }[];
}

export interface PackSendFields {
  explicitSkills: string[];
  explicitCapabilities: CapabilityRefKey[];
  /** 只给本轮签发的插件 id。 */
  pluginIds: string[];
  packs: PackWireEntry[];
}

/** 成员种类 → 能力引用种类（不是能力类的返回 undefined）。 */
const CAPABILITY_KIND_OF: Partial<Record<PackMemberKind, CapabilityKind>> = {
  [PACK_MEMBER_KIND.PLUGIN]: "plugin",
  [PACK_MEMBER_KIND.MCP_SERVER]: "mcp_server",
  [PACK_MEMBER_KIND.MCP_TOOL]: "mcp_tool",
  [PACK_MEMBER_KIND.CLI]: "cli",
};

export interface ExpandInput {
  refs: readonly PowerPackRef[];
  packs: readonly PowerPack[];
  bundles: readonly SkillBundleSummary[];
  /** 用户直接点名的（排在前面，包不重复带）。 */
  explicitSkills: readonly string[];
  explicitCapabilities: readonly CapabilityRefKey[];
  /** 本机可用的 Skill 名；null = 清单没读到，不过滤。 */
  usableSkills: ReadonlySet<string> | null;
}

function memberSkills(pack: PowerPack, bundles: readonly SkillBundleSummary[]): string[] {
  return pack.members.flatMap((member) => {
    if (member.kind === PACK_MEMBER_KIND.SKILL) return [member.target];
    if (member.kind !== PACK_MEMBER_KIND.SKILL_BUNDLE) return [];
    const bundle = bundles.find((item) => item.bundleId === member.target);
    return bundle ? bundle.members.map((item) => item.skillName) : [];
  });
}

export function expandPowerPacks(input: ExpandInput): PackSendFields {
  const skills = [...new Set(input.explicitSkills)];
  const skillSet = new Set(skills);
  const capabilities = [...input.explicitCapabilities];
  const capabilityKeys = new Set(capabilities.map(capabilityKey));
  const pluginIds: string[] = [];
  const packs: PackWireEntry[] = [];
  for (const ref of dedupePackRefs(input.refs)) {
    const pack = input.packs.find((item) => item.packId === ref.id);
    if (!pack) continue;
    const added: string[] = [];
    for (const name of memberSkills(pack, input.bundles)) {
      // 超出的 Skill 整个不带：只进 explicit_skills 不进 skills 会绕过导入包的不预批准规则。
      if (added.length >= PACK_WIRE_SKILLS_MAX) break;
      if (skillSet.has(name) || (input.usableSkills && !input.usableSkills.has(name))) continue;
      skillSet.add(name);
      skills.push(name);
      added.push(name);
    }
    const kbFolders: PackWireEntry["kb_folders"] = [];
    for (const member of pack.members) {
      if (member.kind === PACK_MEMBER_KIND.KB_FOLDER) {
        // 宿主侧 title 是 `#[serde(default)] String`，生成类型因此可选；缺省即空串。
        kbFolders.push({ id: member.target, title: member.title ?? "" });
        continue;
      }
      const kind = CAPABILITY_KIND_OF[member.kind as PackMemberKind];
      if (!kind || capabilities.length >= PACK_CAPABILITIES_MAX) continue;
      const key = capabilityKey({ kind, target: member.target });
      if (capabilityKeys.has(key)) continue;
      capabilityKeys.add(key);
      capabilities.push({ kind, target: member.target });
      if (kind === "plugin") pluginIds.push(member.target);
    }
    packs.push({
      id: pack.packId,
      // 包名在宿主侧已限 40 字；sidecar 同一上限，这里不再截。
      name: pack.name,
      version: pack.version,
      auto_approve: pack.source === PACK_SOURCE_USER,
      skills: added,
      kb_folders: kbFolders,
    });
  }
  return { explicitSkills: skills, explicitCapabilities: capabilities, pluginIds, packs };
}

/** 本轮签发的插件 id：对话点亮集合 + 包带来的（去重，包的排在后面）。 */
export function withPackPluginIds(ids: readonly string[], fields: PackSendFields | null): string[] {
  return fields ? [...new Set([...ids, ...fields.pluginIds])] : [...ids];
}

async function bundlesIfNeeded(packs: readonly PowerPack[]): Promise<SkillBundleSummary[]> {
  const needed = packs.some((pack) =>
    pack.members.some((member) => member.kind === PACK_MEMBER_KIND.SKILL_BUNDLE),
  );
  if (!needed) return [];
  try {
    return await listSkillBundles();
  } catch (error) {
    logger.warn("[power-pack] list skill bundles failed", { error: String(error) });
    return [];
  }
}

/** 读最新清单后展开；没有包 chip 时返回 null（调用方照旧发送）。 */
export async function powerPackSendFields(
  refs: readonly PowerPackRef[] | undefined,
  explicitSkills: readonly string[] | undefined,
  explicitCapabilities: readonly CapabilityRefKey[] | undefined,
): Promise<PackSendFields | null> {
  if (!refs?.length) return null;
  await Promise.all([ensurePowerPacksFresh(), ensureSkillSnapshot()]);
  const ids = new Set(refs.map((ref) => ref.id));
  const packs = usePowerPackStore.getState().packs.filter((pack) => ids.has(pack.packId));
  const snapshot = useSkillSnapshotStore.getState();
  const usableSkills =
    snapshot.loadedAt === null
      ? null
      : new Set(snapshot.skills.filter((skill) => skill.enabled).map((skill) => skill.name));
  return expandPowerPacks({
    refs,
    packs,
    bundles: await bundlesIfNeeded(packs),
    explicitSkills: explicitSkills ?? [],
    explicitCapabilities: explicitCapabilities ?? [],
    usableSkills,
  });
}
