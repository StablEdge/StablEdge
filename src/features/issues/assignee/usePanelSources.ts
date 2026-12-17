/**
 * 负责人面板要读的本机数据：对话列表、已登记的工作区与窗口当前项目、可选模型与窗口默认模型。
 * 只读 store，不发请求；工作区列表还没拉到时按空列表处理（新对话默认不归入工作区）。
 * `workspaces` 含已归档项目（按 uuid 查名字、给已有对话分组用）；
 * `pickableWorkspaces` 只含未归档的（新对话选项目、默认项目用）。
 */
import { useMemo } from "react";
import type { Thread } from "../../../entities/chat/coreTypes";
import type { WorkspaceInfo } from "../../../generated/commands";
import { visibleWorkspaces } from "../../../entities/workspace/visibleWorkspaces";
import { useChatStore } from "../../../stores/chatStore";
import { useModelStore, type ChatModel } from "../../../stores/modelStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

export interface PanelSources {
  threads: readonly Thread[];
  workspaces: readonly WorkspaceInfo[];
  pickableWorkspaces: readonly WorkspaceInfo[];
  activeWorkspaceUuid: string | null;
  models: readonly ChatModel[];
  /** 不选模型时宿主沿用的窗口默认模型（「默认 · 模型名」里显示）。 */
  defaultModelKey: string;
}

const NO_WORKSPACES: readonly WorkspaceInfo[] = [];

export function usePanelSources(): PanelSources {
  const threads = useChatStore((state) => state.threads);
  const workspaces = useWorkspaceStore((state) => state.state?.workspaces ?? NO_WORKSPACES);
  const pickableWorkspaces = useMemo(() => visibleWorkspaces(workspaces), [workspaces]);
  const activeWorkspaceUuid = useWorkspaceStore(
    (state) => state.state?.active_workspace?.uuid ?? null,
  );
  const models = useModelStore((state) => state.models);
  const defaultModelKey = useModelStore((state) => state.selectedModelKey);
  return { threads, workspaces, pickableWorkspaces, activeWorkspaceUuid, models, defaultModelKey };
}
