import { useMemo, useRef } from "react";
import type { TFunction } from "i18next";
import { FolderPlus, Loader2, Upload } from "../../shared/ui/icons";
import { formatBytes } from "../../shared/format/bytes";
import type { StorageObject } from "../../api/storageApi";
import { EmptyState } from "./EmptyState";
import type { CloudTreePathEntry } from "./CloudKnowledgeTree";
import { CloudKnowledgeGrid } from "./CloudKnowledgeGrid";
import { CloudKnowledgeList } from "./CloudKnowledgeList";
import {
  CLOUD_VIEW,
  cloudObject,
  isCloudFolder,
  sortCloudEntries,
  type CloudListEntry,
  type CloudSort,
  type CloudViewMode,
} from "./cloudEntryMeta";
import { CLOUD_PRIMARY_BUTTON_CLASS, CLOUD_SECONDARY_BUTTON_CLASS } from "./cloudKnowledgeClasses";
import { useCloudDrop, type CloudDropSummary } from "./useCloudDrop";

export interface CloudMenuPoint {
  x: number;
  y: number;
}

interface Props {
  t: TFunction<"kb">;
  loading: boolean;
  entries: CloudListEntry[];
  currentFolder: CloudTreePathEntry | null;
  view: CloudViewMode;
  sort: CloudSort;
  onSortChange: (sort: CloudSort) => void;
  canUpload: boolean;
  canCreateFolder: boolean;
  onOpenFolder: (folder: CloudTreePathEntry) => void;
  onPreview: (file: StorageObject) => void;
  onDownload: (file: StorageObject) => void;
  onEntryMenu: (point: CloudMenuPoint, entry: CloudListEntry) => void;
  onCreateMenu: (point: CloudMenuPoint, parent: CloudTreePathEntry) => void;
  onPickFiles: () => void;
  onCreateFolder: () => void;
  onDrop: (summary: CloudDropSummary) => void;
}

/** 拖入时的说明：传到哪个文件夹、几个文件共多大、有几个文件夹不会上传。 */
function DropMessage({
  t,
  folderName,
  summary,
}: {
  t: TFunction<"kb">;
  folderName: string;
  summary: CloudDropSummary | null;
}) {
  const detail = summary
    ? [
        summary.files.length > 0
          ? t("cloud.drop.summary", {
              files: summary.files.length,
              size: formatBytes(summary.bytes),
            })
          : null,
        summary.folders > 0 ? t("cloud.drop.foldersSkipped", { folders: summary.folders }) : null,
      ].filter(Boolean)
    : [];
  return (
    <>
      <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-surface text-brand shadow-sm">
        <Upload size={22} aria-hidden />
      </span>
      <div className="text-title font-medium">{t("cloud.drop.release", { name: folderName })}</div>
      {detail.length > 0 ? (
        <div className="text-caption text-fg-muted">{detail.join(" · ")}</div>
      ) : null}
    </>
  );
}

/** 空文件夹整块是拖放区，给「新建文件夹」「上传文件」两个入口；拖入时高亮成品牌色。 */
function EmptyDropPanel(props: Props & { over: boolean; summary: CloudDropSummary | null }) {
  const { t, over } = props;
  return (
    <div
      className={`m-4 flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-dashed text-center ${
        over ? "border-brand-500 bg-brand-soft text-brand" : "border-line text-fg-muted"
      }`}
    >
      {over ? (
        <DropMessage t={t} folderName={props.currentFolder?.name ?? ""} summary={props.summary} />
      ) : (
        <>
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-surface-active text-fg-secondary">
            <Upload size={22} aria-hidden />
          </span>
          <div className="text-title font-medium text-fg">{t("cloud.drop.hint")}</div>
          <div className="text-caption">{t("cloud.drop.limit")}</div>
          <div className="mt-1 flex gap-2">
            {props.canCreateFolder ? (
              <button
                type="button"
                onClick={props.onCreateFolder}
                className={CLOUD_SECONDARY_BUTTON_CLASS}
              >
                <FolderPlus size={14} aria-hidden />
                {t("action.newFolder")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={props.onPickFiles}
              className={CLOUD_PRIMARY_BUTTON_CLASS}
            >
              <Upload size={14} aria-hidden />
              {t("action.upload")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function CloudKnowledgeContent(props: Props) {
  const { t, loading, entries, currentFolder, view } = props;
  const zoneRef = useRef<HTMLDivElement>(null);
  const dropEnabled = Boolean(currentFolder && props.canUpload);
  const { over, summary } = useCloudDrop(zoneRef, dropEnabled, props.onDrop);
  const sorted = useMemo(() => sortCloudEntries(entries, props.sort), [entries, props.sort]);

  const open = (entry: CloudListEntry) => {
    const object = cloudObject(entry);
    if (isCloudFolder(entry)) {
      props.onOpenFolder({ uuid: entry.uuid, name: entry.name, capabilities: entry.capabilities });
    } else if (object) {
      props.onPreview(object);
    }
  };
  const viewProps = {
    t,
    entries: sorted,
    onOpen: open,
    onContextMenu: (event: React.MouseEvent, entry: CloudListEntry) =>
      props.onEntryMenu({ x: event.clientX, y: event.clientY }, entry),
    onMore: (event: React.MouseEvent<HTMLElement>, entry: CloudListEntry) => {
      const rect = event.currentTarget.getBoundingClientRect();
      props.onEntryMenu({ x: rect.left, y: rect.bottom }, entry);
    },
  };

  let body: React.ReactNode;
  if (loading) {
    body = (
      <div className="flex h-40 items-center justify-center">
        <Loader2 size={24} className="animate-spin text-brand-500" />
      </div>
    );
  } else if (!currentFolder) {
    body = <EmptyState label={t("cloud.selectFromTree")} />;
  } else if (entries.length === 0) {
    body = dropEnabled ? (
      <EmptyDropPanel {...props} over={over} summary={summary} />
    ) : (
      <EmptyState label={t("empty.cloudFolder")} />
    );
  } else {
    body = (
      <>
        <div className="sd-pane-scroll min-h-0 flex-1 select-none overflow-y-auto">
          {view === CLOUD_VIEW.GRID ? (
            <CloudKnowledgeGrid {...viewProps} />
          ) : (
            <CloudKnowledgeList
              {...viewProps}
              sort={props.sort}
              onSortChange={props.onSortChange}
              onDownload={(entry) => {
                const object = cloudObject(entry);
                if (object) props.onDownload(object);
              }}
            />
          )}
        </div>
        {dropEnabled ? (
          <div className="mx-4 mb-3.5 mt-2 flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-dashed border-line text-caption text-fg-subtle">
            <Upload size={14} aria-hidden />
            {t("cloud.drop.hint")}
          </div>
        ) : null}
        {over ? (
          <div className="pointer-events-none absolute inset-3 flex flex-col items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-dashed border-brand-500 bg-brand-soft text-center text-brand">
            <DropMessage t={t} folderName={currentFolder.name} summary={summary} />
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div
      ref={zoneRef}
      {...(dropEnabled ? { "data-fs-dropzone": "" } : {})}
      className="relative flex min-h-0 flex-1 flex-col"
      onContextMenu={(event) => {
        if (!currentFolder?.capabilities.can_create_folder) return;
        event.preventDefault();
        props.onCreateMenu({ x: event.clientX, y: event.clientY }, currentFolder);
      }}
    >
      {body}
    </div>
  );
}
