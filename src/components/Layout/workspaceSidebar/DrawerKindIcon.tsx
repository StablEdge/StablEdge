import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SSH_CONNECTION_STATUS } from "../../../stores/sshConnectionStore";
import { WORKSPACE_KIND_ICONS } from "./workspaceKindIcon";
import { SIDEBAR_ICON_CELL_CLASS } from "./constants";
import { SIDEBAR_ROW_ICON_SIZE } from "./rowGeometry";

/** 抽屉标题图标只关心项目类型与 SSH 连接状态；全局抽屉传 undefined。 */
export interface DrawerKindIconProject {
  remote?: { status: string | null };
  composite?: unknown;
}

interface DrawerKindIconProps {
  project: DrawerKindIconProject | undefined;
  expanded: boolean;
}

/** SSH 状态 → 云图标右下角圆点的配色；未连接 / 未知状态不画圆点。 */
function remoteStatusDotClass(status: string | null): string | null {
  switch (status) {
    case SSH_CONNECTION_STATUS.CONNECTED:
      return "bg-success";
    case SSH_CONNECTION_STATUS.CONNECTING:
    case SSH_CONNECTION_STATUS.RECONNECTING:
      return "bg-brand";
    case SSH_CONNECTION_STATUS.FAILED:
      return "bg-danger";
    default:
      return null;
  }
}

/** 抽屉头图标格：与一级导航同宽（18），16 的图标居中，标题因此和导航文字同列。 */
export function DrawerIconCell({ children }: { children: ReactNode }) {
  return (
    <span data-testid="drawer-icon-cell" className={SIDEBAR_ICON_CELL_CLASS}>
      {children}
    </span>
  );
}

function KindGlyph({ project, expanded }: DrawerKindIconProps) {
  const { t } = useTranslation("workspace");
  if (!project) {
    return (
      <WORKSPACE_KIND_ICONS.none
        size={SIDEBAR_ROW_ICON_SIZE}
        className="shrink-0 text-fg"
        aria-hidden="true"
      />
    );
  }
  if (project.remote) {
    const dot = remoteStatusDotClass(project.remote.status);
    return (
      <span
        className="relative shrink-0 text-fg"
        title={t("sidebar.remoteProject")}
        data-ssh-status={project.remote.status ?? ""}
      >
        <WORKSPACE_KIND_ICONS.ssh size={SIDEBAR_ROW_ICON_SIZE} />
        {dot && (
          <span
            aria-hidden="true"
            className={`absolute -bottom-px -right-px h-1.5 w-1.5 rounded-full ring-1 ring-bg ${dot}`}
          />
        )}
      </span>
    );
  }
  if (project.composite) {
    return (
      <span className="shrink-0 text-info" title={t("sidebar.compositeProject")}>
        <WORKSPACE_KIND_ICONS.composite size={SIDEBAR_ROW_ICON_SIZE} />
      </span>
    );
  }
  const Icon = expanded ? WORKSPACE_KIND_ICONS.localOpen : WORKSPACE_KIND_ICONS.local;
  return <Icon size={SIDEBAR_ROW_ICON_SIZE} className="shrink-0 text-fg" aria-hidden="true" />;
}

/** 抽屉标题前的类型图标：本地项目文件夹、SSH 项目云（连接状态用角标圆点）、联调组层叠、非项目抽屉对话。 */
export function DrawerKindIcon(props: DrawerKindIconProps) {
  return (
    <DrawerIconCell>
      <KindGlyph {...props} />
    </DrawerIconCell>
  );
}
