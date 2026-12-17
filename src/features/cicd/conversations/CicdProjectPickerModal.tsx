import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, Folder, GitBranch } from "../../../shared/ui/icons";
import type { WorkspaceInfo } from "../../../generated/commands";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import type { GitNotice } from "../../git-actions/gitActionsNotice";
import { pickableWorkspaces, repoLabel } from "./cicdConversationTargets";

interface CicdProjectPickerModalProps {
  workspaces: readonly WorkspaceInfo[];
  /** 正在选仓库的项目；`null` 时列项目。 */
  workspace: WorkspaceInfo | null;
  /** `workspace` 里可绑定的仓库根；`null` 为还在查找。 */
  repos: string[] | null;
  busy: boolean;
  error: GitNotice | null;
  onPickWorkspace: (workspace: WorkspaceInfo) => void;
  onPickRepo: (repoRoot: string) => void;
  onBack: () => void;
  onCancel: () => void;
}

const ROW_CLASS =
  "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-body text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50";
const FOOTER_BUTTON_CLASS =
  "rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50";

function Row({
  icon,
  name,
  detail,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  name: string;
  detail: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        title={detail}
        className={ROW_CLASS}
      >
        {icon}
        <span className="truncate">{name}</span>
        <span className="min-w-0 flex-1 truncate text-caption text-fg-muted">{detail}</span>
      </button>
    </li>
  );
}

/**
 * 「+」的两级选择：先选本地项目，再选项目里的 Git 仓库（项目根本身或项目内的独立子仓库）。
 * 项目只有一个仓库时调用方直接新建，不会停在选仓库这一级。
 */
export function CicdProjectPickerModal({
  workspaces,
  workspace,
  repos,
  busy,
  error,
  onPickWorkspace,
  onPickRepo,
  onBack,
  onCancel,
}: CicdProjectPickerModalProps) {
  const { t } = useTranslation("workspace");
  const options = useMemo(() => pickableWorkspaces(workspaces), [workspaces]);
  const choosingRepo = workspace !== null;

  const body = () => {
    if (!workspace) {
      if (options.length === 0) {
        return <p className="text-body text-fg-muted">{t("cicd.conversations.pickEmpty")}</p>;
      }
      return (
        <ul className="space-y-0.5" data-testid="cicd-project-picker">
          {options.map((ws) => (
            <Row
              key={ws.uuid}
              icon={<Folder size={14} className="shrink-0 text-fg-muted" />}
              name={ws.name}
              detail={ws.path}
              disabled={busy}
              onClick={() => onPickWorkspace(ws)}
            />
          ))}
        </ul>
      );
    }
    if (repos === null) {
      return <p className="text-body text-fg-muted">{t("cicd.conversations.pickRepoLoading")}</p>;
    }
    if (repos.length === 0) {
      return <p className="text-body text-fg-muted">{t("cicd.conversations.pickRepoEmpty")}</p>;
    }
    return (
      <ul className="max-h-80 space-y-0.5 overflow-y-auto" data-testid="cicd-repo-picker">
        {repos.map((root) => (
          <Row
            key={root}
            icon={<GitBranch size={14} className="shrink-0 text-fg-muted" />}
            name={repoLabel(workspace.path, root) || t("cicd.conversations.repoProjectRoot")}
            detail={root}
            disabled={busy}
            onClick={() => onPickRepo(root)}
          />
        ))}
      </ul>
    );
  };

  return (
    <AppModal variant="compact" onClose={onCancel} dismissible={!busy}>
      <AppModalHeader
        title={t(
          choosingRepo ? "cicd.conversations.pickRepoTitle" : "cicd.conversations.pickTitle",
        )}
        description={
          workspace
            ? t("cicd.conversations.pickRepoDescription", { project: workspace.name })
            : t("cicd.conversations.pickDescription")
        }
        closeLabel={t("sidebar.cancel")}
      />
      <AppModalBody className="space-y-2">
        {error && (
          <InlineAlert tone="danger" data-testid="cicd-conversation-error" title={error.detail}>
            {t(error.key, error.params)}
          </InlineAlert>
        )}
        {body()}
      </AppModalBody>
      <AppModalFooter>
        {choosingRepo && (
          <button
            type="button"
            onClick={onBack}
            disabled={busy}
            className={`${FOOTER_BUTTON_CLASS} mr-auto inline-flex items-center gap-1`}
          >
            <ChevronLeft size={14} />
            {t("cicd.conversations.pickBack")}
          </button>
        )}
        <button type="button" onClick={onCancel} disabled={busy} className={FOOTER_BUTTON_CLASS}>
          {t("sidebar.cancel")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
