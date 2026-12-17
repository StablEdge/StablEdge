import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { formatBytes } from "../../shared/format/bytes";
import { ArtifactFileIcon } from "./ArtifactFileIcon";
import { artifactQuickActions } from "./artifactQuickActions";
import {
  ARTIFACT_ACTION_CLASS,
  ARTIFACT_ACTION_ICON_SIZE,
  ARTIFACT_ACTION_PRIMARY_CLASS,
  ARTIFACT_ACTIONS_CLASS,
  ARTIFACT_CARD_CLASS,
  ARTIFACT_ICON_TILE_CLASS,
  ARTIFACT_SOURCE,
} from "./constants";
import type { ArtifactCardLabels, ArtifactItem, ArtifactSource } from "./types";

interface ArtifactCardProps {
  item: ArtifactItem;
  labels: ArtifactCardLabels;
  busy?: boolean;
  footer?: ReactNode;
  onOpenWorkspace: () => void;
  onOpen: () => void;
  onReveal: () => void;
  onSaveAs: () => void;
  /** 仅插件包产物需要；不传则不显示安装按钮。 */
  onInstall?: () => void;
  /** 仅调研报告：复制到项目 `docs/subagent-reports/`；不传则不显示。 */
  onSaveToProject?: () => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
}

function sourceLabel(source: string | undefined, labels: ArtifactCardLabels): string {
  if (
    source === ARTIFACT_SOURCE.GENERATED ||
    source === ARTIFACT_SOURCE.FOUND ||
    source === ARTIFACT_SOURCE.MODIFIED ||
    source === ARTIFACT_SOURCE.REFERENCE ||
    source === ARTIFACT_SOURCE.SUBAGENT_REPORT
  ) {
    return labels.source[source as ArtifactSource];
  }
  return labels.source.default;
}

function ArtifactAction({
  label,
  disabled,
  onClick,
  primary = false,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  primary?: boolean;
  children: ReactNode;
}) {
  const stopAndRun = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onClick();
  };
  return (
    <button
      type="button"
      onClick={stopAndRun}
      disabled={disabled}
      className={primary ? ARTIFACT_ACTION_PRIMARY_CLASS : ARTIFACT_ACTION_CLASS}
      title={label}
      aria-label={label}
    >
      {children}
    </button>
  );
}

export function ArtifactCard({
  item,
  labels,
  busy = false,
  footer,
  onOpenWorkspace,
  onOpen,
  onReveal,
  onSaveAs,
  onInstall,
  onSaveToProject,
  onContextMenu,
}: ArtifactCardProps) {
  const displayTitle = item.title?.trim() || item.fileName;
  const quickActions = artifactQuickActions(
    item.fileName,
    {
      open: onOpen,
      reveal: onReveal,
      saveAs: onSaveAs,
      install: onInstall,
      saveToProject: onSaveToProject,
    },
    labels,
  );
  const description = item.description?.trim();
  const showMeta = Boolean(item.title || item.description || item.source);
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onOpenWorkspace();
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpenWorkspace}
      onKeyDown={handleKeyDown}
      onContextMenu={onContextMenu}
      aria-disabled={busy}
      className={ARTIFACT_CARD_CLASS}
      title={labels.openWorkspace}
    >
      <div className={ARTIFACT_ICON_TILE_CLASS}>
        <ArtifactFileIcon fileName={item.fileName} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate text-body font-medium text-fg transition-colors group-hover:text-brand">
            {displayTitle}
          </p>
          {showMeta ? (
            <span className="shrink-0 rounded-full border border-line px-1.5 text-micro leading-4 text-fg-muted">
              {sourceLabel(item.source, labels)}
            </span>
          ) : null}
        </div>
        {description ? (
          <p className="mt-0.5 truncate text-caption text-fg-muted">{description}</p>
        ) : null}
        <p className="truncate text-caption text-fg-subtle">
          {item.fileName}
          {item.fileSize > 0 ? ` · ${formatBytes(item.fileSize)}` : ""}
        </p>
        {footer}
      </div>
      <div className={ARTIFACT_ACTIONS_CLASS}>
        {quickActions.map(({ id, label, icon: Icon, primary, run }) => (
          <ArtifactAction key={id} label={label} disabled={busy} onClick={run} primary={primary}>
            <Icon size={ARTIFACT_ACTION_ICON_SIZE} />
          </ArtifactAction>
        ))}
      </div>
    </div>
  );
}
