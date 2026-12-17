/** 办公室可选的项目（与对话页同一份项目列表）及其名字、图标。 */
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Boxes, Folder, FolderX, Server } from "../../shared/ui/icons";
import type { WorkspaceInfo } from "../../generated/commands";
import { isWorkspaceArchived } from "../../entities/workspace/visibleWorkspaces";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  WORKSPACE_KIND_COMPOSITE,
  WORKSPACE_KIND_SSH,
} from "../../components/Layout/workspaceSidebar/constants";

const NO_WORKSPACES: WorkspaceInfo[] = [];

export function projectIcon(kind: string | undefined) {
  if (kind === WORKSPACE_KIND_SSH) return Server;
  if (kind === WORKSPACE_KIND_COMPOSITE) return Boxes;
  return kind ? Folder : FolderX;
}

export interface ProjectOption {
  uuid: string | null;
  name: string;
  kind: string | undefined;
}

/** 第一项是不绑定项目；已归档项目不列，但 `keepUuid`（当前绑定的那个）照常保留。 */
export function useProjectOptions(keepUuid: string | null = null): ProjectOption[] {
  const { t } = useTranslation("pages");
  const all = useWorkspaceStore((state) => state.state?.workspaces ?? NO_WORKSPACES);
  const workspaces = useMemo(
    () => all.filter((ws) => !isWorkspaceArchived(ws) || ws.uuid === keepUuid),
    [all, keepUuid],
  );
  return [
    { uuid: null, name: t("agentTeam.project.none"), kind: undefined },
    ...workspaces.map((ws) => ({ uuid: ws.uuid, name: ws.name, kind: ws.kind })),
  ];
}

/** 项目名；`null` 是不绑定项目，已删掉的项目单独说明。 */
export function useProjectName(): (uuid: string | null) => string {
  const { t } = useTranslation("pages");
  const workspaces = useWorkspaceStore((state) => state.state?.workspaces ?? NO_WORKSPACES);
  return useCallback(
    (uuid: string | null) => {
      if (uuid === null) return t("agentTeam.project.none");
      return workspaces.find((ws) => ws.uuid === uuid)?.name ?? t("agentTeam.project.removed");
    },
    [workspaces, t],
  );
}
