/**
 * 编辑功力包时可选的成员：本机已装的 Skill、Skill 合集、插件、MCP 服务、CLI，以及云端文本知识库。
 *
 * 各来源分别读、分别兜底：某一类读失败（如离线时知识库）只是那一类为空，不挡住其余的。
 * 插件 / MCP / CLI 用「/」菜单同一份能力快照（`capabilitySnapshotStore`），不另起请求。
 */
import { useEffect, useMemo, useState } from "react";
import { listStorageFolders } from "../../../api/storageApi";
import { loadSkillCatalog } from "../../../components/Chat/chatHelpers";
import { logger } from "../../../platform/log";
import { listSkillBundles } from "../../../platform/skillInstall";
import {
  ensureCapabilitySnapshot,
  useCapabilityLookup,
} from "../../chat/capability-mention/catalog/capabilitySnapshotStore";
import { PACK_MEMBER_KIND, type PackMemberKind } from "../../chat/power-pack/constants";
import { findTextKbContainer, listKnowledgeBases } from "../../knowledge-base/text-kb/textKbData";
import { textKbEntryCodes } from "../../knowledge-base/text-kb/useTextKbTree";
import { BUILD_CAPS } from "../../../platform/buildFlavor";

export interface PackCandidate {
  kind: PackMemberKind;
  target: string;
  title: string;
  description: string;
}

/** 插件自带的 Skill 跟着插件走，不单列。 */
const PLUGIN_SKILL_PREFIX = "plugin.";

/** 编辑框里分组的顺序。 */
export const PACK_CANDIDATE_KIND_ORDER: readonly PackMemberKind[] = [
  PACK_MEMBER_KIND.SKILL,
  PACK_MEMBER_KIND.SKILL_BUNDLE,
  PACK_MEMBER_KIND.PLUGIN,
  PACK_MEMBER_KIND.MCP_SERVER,
  PACK_MEMBER_KIND.MCP_TOOL,
  PACK_MEMBER_KIND.CLI,
  PACK_MEMBER_KIND.KB_FOLDER,
];

/** 成员身份键（`kind:target`）。 */
export function packMemberKey(member: { kind: string; target: string }): string {
  return `${member.kind}:${member.target}`;
}

async function settle<T>(label: string, load: () => Promise<T[]>): Promise<T[]> {
  try {
    return await load();
  } catch (error) {
    logger.warn(`[power-pack] load ${label} candidates failed`, { error: String(error) });
    return [];
  }
}

async function loadSkillCandidates(): Promise<PackCandidate[]> {
  const skills = await loadSkillCatalog();
  return skills
    .filter((skill) => !skill.name.startsWith(PLUGIN_SKILL_PREFIX))
    .map((skill) => ({
      kind: PACK_MEMBER_KIND.SKILL,
      target: skill.name,
      title: skill.name,
      description: skill.description,
    }));
}

async function loadBundleCandidates(): Promise<PackCandidate[]> {
  const bundles = await listSkillBundles();
  return bundles.map((bundle) => ({
    kind: PACK_MEMBER_KIND.SKILL_BUNDLE,
    target: bundle.bundleId,
    title: bundle.name,
    description: bundle.members.map((member) => member.skillName).join(", "),
  }));
}

async function loadKbCandidates(): Promise<PackCandidate[]> {
  const roots = await listStorageFolders();
  const codes = textKbEntryCodes();
  const entries = roots.filter((root) => codes.includes(root.folder_code));
  const lists = await Promise.all(
    entries.map(async (entry) => {
      const container = await findTextKbContainer(entry.uuid);
      const kbs = container ? await listKnowledgeBases(container.uuid) : [];
      return kbs.map((kb) => ({
        kind: PACK_MEMBER_KIND.KB_FOLDER,
        target: kb.uuid,
        title: kb.name,
        description: entry.name,
      }));
    }),
  );
  return lists.flat();
}

/** 插件 / MCP 服务 / MCP 工具 / CLI 的成员种类（与能力引用种类同名）。
 *  MCP 工具只列快照里已经读过工具的服务。 */
const LOOKUP_KINDS: ReadonlySet<string> = new Set([
  PACK_MEMBER_KIND.PLUGIN,
  PACK_MEMBER_KIND.MCP_SERVER,
  PACK_MEMBER_KIND.MCP_TOOL,
  PACK_MEMBER_KIND.CLI,
]);

/** 打开编辑框时读一次全部候选；`loading` 在异步来源读完前为 true。 */
export function usePackCandidates(): { candidates: PackCandidate[]; loading: boolean } {
  const lookup = useCapabilityLookup();
  const [loaded, setLoaded] = useState<PackCandidate[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void ensureCapabilitySnapshot();
    void Promise.all([
      settle("skill", loadSkillCandidates),
      settle("bundle", loadBundleCandidates),
      // 知识库候选来自云端文本知识库（UB）：StablEdge Me 没有。
      ...(BUILD_CAPS.UB_SERVICES ? [settle("kb", loadKbCandidates)] : []),
    ]).then((lists) => {
      if (!cancelled) setLoaded(lists.flat());
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const candidates = useMemo(() => {
    const tools = Object.values(lookup.toolsByServer).flat();
    const capabilities: PackCandidate[] = [...lookup.items.values(), ...tools]
      .filter((item) => LOOKUP_KINDS.has(item.ref.kind))
      .map((item) => ({
        kind: item.ref.kind as PackMemberKind,
        target: item.ref.target,
        title: item.ref.title,
        description: item.description,
      }));
    return [...(loaded ?? []), ...capabilities];
  }, [loaded, lookup.items, lookup.toolsByServer]);

  return { candidates, loading: loaded === null };
}
