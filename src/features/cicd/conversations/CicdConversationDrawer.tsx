import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Workflow, X } from "../../../shared/ui/icons";
import type { Thread } from "../../../entities/chat/types";
import type { WorkspaceInfo } from "../../../generated/commands";
import { WorkspaceDrawer } from "../../../components/Layout/workspaceSidebar/WorkspaceDrawer";
import { SIDEBAR_ROW_ICON_SIZE } from "../../../components/Layout/workspaceSidebar/rowGeometry";
import { SIDEBAR_DRAWER_KEY_CICD } from "../../../components/Layout/workspaceSidebar/constants";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { useHoldSidebarFloating } from "../../../stores/sidebarFloatingStore";
import { visibleWorkspaces } from "../../../entities/workspace/visibleWorkspaces";
import { useCicdConversationStore } from "./cicdConversationStore";
import { CicdProjectPickerModal } from "./CicdProjectPickerModal";
import { useCreateCicdConversation } from "./useCreateCicdConversation";

interface CicdConversationDrawerProps {
  threads: Thread[];
  workspaces: readonly WorkspaceInfo[];
  expanded: boolean;
  onToggle: () => void;
  activeThreadId: string | null;
  onSwitch: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string, isPinned: boolean) => void;
  isRunning: boolean;
}

/**
 * 侧栏「CI/CD」抽屉（方案 §13.1）：放在「全局」之上，外观与交互沿用 `WorkspaceDrawer`，
 * 行内标出所属项目名；「+」新建并绑定 CI/CD 对话。
 */
export function CicdConversationDrawer({
  threads,
  workspaces,
  ...drawer
}: CicdConversationDrawerProps) {
  const { t } = useTranslation("workspace");
  const byThread = useCicdConversationStore((s) => s.byThread);
  const create = useCreateCicdConversation();
  useHoldSidebarFloating(create.picking);

  const projectNames = useMemo(
    () => new Map(workspaces.map((ws) => [ws.uuid, ws.name])),
    [workspaces],
  );
  // 行内项目名用全量（已归档项目名下的 CI/CD 对话也要标名字），新建时可选的项目去掉已归档的。
  const pickable = useMemo(() => visibleWorkspaces(workspaces), [workspaces]);
  const threadMeta = useCallback(
    (thread: Thread) => {
      const uuid = byThread[thread.id]?.workspaceUuid;
      return uuid ? projectNames.get(uuid) : undefined;
    },
    [byThread, projectNames],
  );

  return (
    <>
      <WorkspaceDrawer
        title={t("cicd.conversations.drawer")}
        drawerKey={SIDEBAR_DRAWER_KEY_CICD}
        icon={
          <Workflow size={SIDEBAR_ROW_ICON_SIZE} className="shrink-0 text-fg" aria-hidden="true" />
        }
        threads={threads}
        threadMeta={threadMeta}
        onCreateThread={create.start}
        {...drawer}
      />
      {create.error && !create.picking && (
        <InlineAlert
          tone="danger"
          data-testid="cicd-conversation-error"
          title={create.error.detail}
          actions={
            <button
              type="button"
              onClick={create.clearError}
              aria-label={t("sidebar.closeAria")}
              className="rounded-md p-0.5 transition-colors hover:bg-surface-hover"
            >
              <X size={12} />
            </button>
          }
        >
          {t(create.error.key, create.error.params)}
        </InlineAlert>
      )}
      {create.picking && (
        <CicdProjectPickerModal
          workspaces={pickable}
          workspace={create.workspace}
          repos={create.repos}
          busy={create.busy}
          error={create.error}
          onPickWorkspace={create.pickWorkspace}
          onPickRepo={create.pickRepo}
          onBack={create.back}
          onCancel={create.cancelPick}
        />
      )}
    </>
  );
}
