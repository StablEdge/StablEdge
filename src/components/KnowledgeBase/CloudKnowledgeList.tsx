import type { TFunction } from "i18next";
import { ArrowDown, ArrowUp, Download, Folder, Globe, MoreHorizontal } from "../../shared/ui/icons";
import { KindAvatar } from "../../shared/ui/KindAvatar";
import { formatBytes } from "../../shared/format/bytes";
import { FileIcon } from "../fileIcons/FileIcon";
import { CloudReadOnlyLock } from "./CloudKnowledgeTree";
import {
  CLOUD_SORT,
  cloudIconFileName,
  cloudObject,
  cloudUpdatedText,
  cloudUploaderName,
  isCloudFolder,
  openEntryLabel,
  uploaderTone,
  type CloudListEntry,
  type CloudSort,
  type CloudSortKey,
} from "./cloudEntryMeta";
import { CLOUD_ROW_ACTION_CLASS } from "./cloudKnowledgeClasses";

/** 名称 / 修改时间 / 大小 / 上传者 / 行内操作。 */
const ROW_GRID_CLASS =
  "grid grid-cols-[minmax(0,1fr)_9rem_6rem_8rem_4rem] items-center gap-3 px-2.5";
const UPLOADER_AVATAR_PX = 18;
const EMPTY_CELL = "—";

export interface CloudEntryViewProps {
  t: TFunction<"kb">;
  entries: CloudListEntry[];
  onOpen: (entry: CloudListEntry) => void;
  onContextMenu: (event: React.MouseEvent, entry: CloudListEntry) => void;
  /** 「更多」按钮：在按钮下方弹出与右键相同的菜单。 */
  onMore: (event: React.MouseEvent<HTMLElement>, entry: CloudListEntry) => void;
}

interface Props extends CloudEntryViewProps {
  sort: CloudSort;
  onSortChange: (sort: CloudSort) => void;
  onDownload: (entry: CloudListEntry) => void;
}

function SortHeader({
  label,
  column,
  sort,
  onSortChange,
}: {
  label: string;
  column: CloudSortKey;
  sort: CloudSort;
  onSortChange: (sort: CloudSort) => void;
}) {
  const active = sort.key === column;
  const Arrow = sort.desc ? ArrowDown : ArrowUp;
  return (
    <button
      type="button"
      aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
      onClick={() =>
        onSortChange({ key: column, desc: active ? !sort.desc : column !== CLOUD_SORT.NAME })
      }
      className={`inline-flex min-w-0 items-center gap-1 justify-self-start rounded px-1 -mx-1 transition-colors hover:text-fg ${
        active ? "text-fg-muted" : ""
      }`}
    >
      {label}
      {active ? <Arrow size={12} aria-hidden /> : null}
    </button>
  );
}

function Uploader({ entry }: { entry: CloudListEntry }) {
  const name = cloudUploaderName(entry);
  if (!name) return <span>{EMPTY_CELL}</span>;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <KindAvatar tone={uploaderTone(name)} sizePx={UPLOADER_AVATAR_PX} name={name} />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** A 版列表（默认视图）：只读项名字后加小锁，企业公开是名字后的小标签；行内操作悬停才出现。 */
export function CloudKnowledgeList({
  t,
  entries,
  sort,
  onSortChange,
  onOpen,
  onContextMenu,
  onMore,
  onDownload,
}: Props) {
  return (
    <div className="px-2.5 pt-1">
      <div
        className={`${ROW_GRID_CLASS} h-8 border-b border-line-hairline text-caption text-fg-subtle`}
      >
        <SortHeader
          label={t("cloud.list.name")}
          column={CLOUD_SORT.NAME}
          sort={sort}
          onSortChange={onSortChange}
        />
        <SortHeader
          label={t("cloud.list.updated")}
          column={CLOUD_SORT.UPDATED}
          sort={sort}
          onSortChange={onSortChange}
        />
        <span>{t("cloud.list.size")}</span>
        <span>{t("cloud.list.uploader")}</span>
        <span />
      </div>
      {entries.map((entry) => {
        const folder = isCloudFolder(entry);
        const object = cloudObject(entry);
        return (
          <div
            key={entry.uuid}
            className={`${ROW_GRID_CLASS} group mt-px h-10 rounded-md text-fg-secondary transition-colors hover:bg-surface-hover`}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onContextMenu(event, entry);
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                aria-label={openEntryLabel(t, entry)}
                onClick={() => onOpen(entry)}
                className="flex min-w-0 items-center gap-2.5 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {folder ? (
                  <Folder
                    size={20}
                    strokeWidth={1.6}
                    aria-hidden
                    className="shrink-0 fill-surface-hover text-fg-subtle"
                  />
                ) : (
                  <FileIcon fileName={cloudIconFileName(entry)} size={20} />
                )}
                <span className="truncate text-body text-fg">{entry.name}</span>
              </button>
              {entry.capabilities.read_only ? <CloudReadOnlyLock /> : null}
              {object?.visibility === "public" ? (
                <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-surface-active px-2 text-micro text-fg-muted">
                  <Globe size={11} aria-hidden />
                  {t("cloud.visibility.public")}
                </span>
              ) : null}
            </div>
            <span className="truncate text-caption text-fg-muted">
              {cloudUpdatedText(entry) ?? EMPTY_CELL}
            </span>
            <span className="truncate text-caption text-fg-muted">
              {folder || !object ? EMPTY_CELL : formatBytes(object.size_bytes)}
            </span>
            <span className="min-w-0 text-caption text-fg-muted">
              <Uploader entry={entry} />
            </span>
            <span className="flex justify-end gap-0.5">
              {object?.object_kind === "file" ? (
                <button
                  type="button"
                  aria-label={t("cloud.download.action")}
                  title={t("cloud.download.action")}
                  onClick={() => onDownload(entry)}
                  className={CLOUD_ROW_ACTION_CLASS}
                >
                  <Download size={14} aria-hidden />
                </button>
              ) : null}
              {object ? (
                <button
                  type="button"
                  aria-label={t("cloud.list.more")}
                  title={t("cloud.list.more")}
                  onClick={(event) => onMore(event, entry)}
                  className={CLOUD_ROW_ACTION_CLASS}
                >
                  <MoreHorizontal size={14} aria-hidden />
                </button>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}
