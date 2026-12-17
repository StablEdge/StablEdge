import { useEffect, useMemo } from "react";
import type { Thread } from "../../../../entities/chat/types";
import { startThreadLinkSync, useThreadLinkStore } from "../threadLinkStore";
import { groupThreadsByLink, type SidebarLinkView } from "./groupThreadsByLink";
import type { SidebarLinkContextValue } from "./sidebarLinkContext";
import { useSidebarMasterExpandStore } from "./sidebarMasterExpandStore";

interface NamedWorkspace {
  uuid: string;
  name: string;
}

/**
 * 左栏接主从关系：订阅宿主关系、算出分组视图与挂载点上下文，
 * 并在关系变化（解除全部 / 删除对话）后清理不再是主对话的展开记录。
 */
export function useSidebarLinkView(
  threads: Thread[],
  workspaces: readonly NamedWorkspace[] | undefined,
): { view: SidebarLinkView; context: SidebarLinkContextValue } {
  const groups = useThreadLinkStore((s) => s.groups);
  const loaded = useThreadLinkStore((s) => s.loaded);
  useEffect(() => startThreadLinkSync(), []);
  useEffect(() => {
    if (loaded) useSidebarMasterExpandStore.getState().prune(new Set(Object.keys(groups)));
  }, [groups, loaded]);

  const view = useMemo(() => groupThreadsByLink(threads, groups), [threads, groups]);
  const names = useMemo(
    () => new Map((workspaces ?? []).map((workspace) => [workspace.uuid, workspace.name])),
    [workspaces],
  );
  const context = useMemo<SidebarLinkContextValue>(
    () => ({
      groups,
      activity: view.activity,
      projectName: (uuid) => (uuid ? names.get(uuid) : undefined),
    }),
    [groups, view.activity, names],
  );
  return { view, context };
}
