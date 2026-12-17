/**
 * 「/」菜单的数据组装：把技能与能力目录拼成菜单行、各分类计数、可选行与下标，以及 MCP
 * 服务器行的「N 个工具」。只出数据，状态与动作在 `useCapabilityMenu`。
 */
import { useMemo } from "react";
import type { SkillBrief } from "../../../../components/Chat/chatHelpers";
import type { CapabilityCatalog } from "../catalog/useCapabilityCatalog";
import type { PowerPack } from "../../../../platform/powerPack";
import { useCapabilitySnapshotStore } from "../catalog/capabilitySnapshotStore";
import {
  buildCapabilityMenuRows,
  capabilityMenuCounts,
  isSelectableMenuRow,
  type CapabilityMenuRow,
  type CapabilityMenuTab,
} from "./capabilityMenuRows";

export interface UseCapabilityMenuDataParams {
  /** 功力包清单（宿主顺序）。 */
  packs: readonly PowerPack[];
  skills: readonly SkillBrief[];
  catalog: CapabilityCatalog;
  /** 去掉分类前缀后的过滤词。 */
  text: string;
  tab: CapabilityMenuTab;
  expanded: ReadonlySet<string>;
  pinned: ReadonlySet<string>;
}

export function useCapabilityMenuData({
  packs,
  skills,
  catalog,
  text,
  tab,
  expanded,
  pinned,
}: UseCapabilityMenuDataParams) {
  const menuPacks = useMemo(
    () =>
      packs.map((pack) => ({
        id: pack.packId,
        name: pack.name,
        description: pack.description,
        memberCount: pack.members.length,
      })),
    [packs],
  );
  const input = useMemo(
    () => ({
      packs: menuPacks,
      skills,
      items: catalog.allItems,
      toolsByServer: catalog.toolsByServer,
      query: text,
      tab,
      expanded,
      pinned,
      localAllowed: catalog.localToolsAllowed,
    }),
    [
      menuPacks,
      skills,
      catalog.allItems,
      catalog.toolsByServer,
      text,
      tab,
      expanded,
      pinned,
      catalog.localToolsAllowed,
    ],
  );
  const rows = useMemo(() => buildCapabilityMenuRows(input), [input]);
  const counts = useMemo(() => capabilityMenuCounts(input), [input]);
  const selectable = useMemo(() => rows.filter(isSelectableMenuRow), [rows]);

  /** 每行在可选行里的下标（不可选的行为 -1）。 */
  const selectIndex = useMemo(() => {
    const map = new Map<CapabilityMenuRow, number>();
    selectable.forEach((row, idx) => map.set(row, idx));
    return map;
  }, [selectable]);

  return { rows, counts, selectable, selectIndex };
}

/** 服务器 id → 可用工具数（菜单行的「N 个工具」）。 */
export function useServerToolCounts(): Record<string, number> {
  const servers = useCapabilitySnapshotStore((s) => s.servers);
  return useMemo(
    () =>
      Object.fromEntries(
        servers.map((server) => [server.id, Math.max(server.toolCount - server.newToolCount, 0)]),
      ),
    [servers],
  );
}
