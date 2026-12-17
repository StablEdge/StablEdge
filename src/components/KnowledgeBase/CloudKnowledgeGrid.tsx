import { Folder, MoreHorizontal } from "../../shared/ui/icons";
import { HoverTip } from "../../shared/ui/overlay/HoverTip";
import { formatBytes } from "../../shared/format/bytes";
import { FileIcon } from "../fileIcons/FileIcon";
import type { CloudEntryViewProps } from "./CloudKnowledgeList";
import { CloudReadOnlyLock } from "./CloudKnowledgeTree";
import {
  cloudIconFileName,
  cloudObject,
  cloudUpdatedText,
  cloudUploaderName,
  isCloudFolder,
  middleEllipsis,
  openEntryLabel,
  type CloudListEntry,
} from "./cloudEntryMeta";
import { CLOUD_ROW_ACTION_CLASS } from "./cloudKnowledgeClasses";

const GRID_ICON_PX = 40;

function metaLine(entry: CloudListEntry): string {
  const object = cloudObject(entry);
  const time = cloudUpdatedText(entry);
  const parts = isCloudFolder(entry) || !object ? [time] : [formatBytes(object.size_bytes), time];
  return parts.filter(Boolean).join(" · ");
}

/**
 * 网格视图（B 版样子）：128px 卡片、40px 图标；只读在左上角放小锁，「更多」悬停才出现。
 * 长文件名中间省略、保留扩展名，悬停提示给出全名和上传者。
 */
export function CloudKnowledgeGrid({
  t,
  entries,
  onOpen,
  onContextMenu,
  onMore,
}: CloudEntryViewProps) {
  const folders = entries.filter(isCloudFolder).length;
  return (
    <div className="px-4 pb-2 pt-4">
      <div className="grid grid-cols-[repeat(auto-fill,8.5rem)] gap-2.5">
        {entries.map((entry) => {
          const uploader = cloudUploaderName(entry);
          const tip = uploader
            ? t("cloud.grid.tip", { name: entry.name, who: uploader })
            : entry.name;
          return (
            <div
              key={entry.uuid}
              className="group relative flex min-w-0 flex-col rounded-lg transition-colors hover:bg-surface-hover"
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onContextMenu(event, entry);
              }}
            >
              <HoverTip label={tip}>
                {({ ref, getReferenceProps, tipHandlers }) => (
                  <button
                    {...getReferenceProps(tipHandlers)}
                    ref={ref}
                    type="button"
                    aria-label={openEntryLabel(t, entry)}
                    onClick={() => onOpen(entry)}
                    className="flex min-w-0 flex-col items-center rounded-lg px-2 pb-2 pt-3.5 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <span className="flex h-11 items-center justify-center">
                      {isCloudFolder(entry) ? (
                        <Folder
                          size={GRID_ICON_PX}
                          strokeWidth={1.3}
                          aria-hidden
                          className="fill-surface-hover text-fg-subtle"
                        />
                      ) : (
                        <FileIcon fileName={cloudIconFileName(entry)} size={GRID_ICON_PX} />
                      )}
                    </span>
                    <span className="mt-2 line-clamp-2 w-full break-all text-caption leading-4 text-fg">
                      {middleEllipsis(entry.name)}
                    </span>
                    <span className="mt-0.5 w-full truncate text-micro text-fg-subtle">
                      {metaLine(entry)}
                    </span>
                  </button>
                )}
              </HoverTip>
              {entry.capabilities.read_only ? (
                <CloudReadOnlyLock className="absolute left-2.5 top-2.5" />
              ) : null}
              {cloudObject(entry) ? (
                <button
                  type="button"
                  aria-label={t("cloud.list.more")}
                  title={t("cloud.list.more")}
                  onClick={(event) => onMore(event, entry)}
                  className={`${CLOUD_ROW_ACTION_CLASS} absolute right-1.5 top-1.5 h-6 w-6 bg-surface`}
                >
                  <MoreHorizontal size={14} aria-hidden />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="mt-3 text-caption text-fg-subtle">
        {t("cloud.grid.count", { total: entries.length, folders })}
      </div>
    </div>
  );
}
