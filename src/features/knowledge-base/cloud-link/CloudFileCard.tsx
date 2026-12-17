/**
 * 云盘链接的两种外观：单独成段时是卡片（图标、名称、大小、类型、更新时间 + 预览 / 下载 /
 * 定位），在句中时是 chip（图标 + 名称，点击预览）。渲染在 Markdown 的 `<p>` 里，只用 span。
 */
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Download, Eye, FolderSearch } from "../../../shared/ui/icons";
import type { StorageObjectDetail } from "../../../api/storageDocumentContent";
import { FileIcon } from "../../../components/fileIcons/FileIcon";
import { extension } from "../../../components/KnowledgeBase/cloudPreviewKind";
import { formatDateTime, getLocale } from "../../../i18n";
import { formatBytes } from "../../../shared/format/bytes";
import {
  CLOUD_CARD_ACTION_CLASS,
  CLOUD_CARD_ACTION_ICON_SIZE,
  CLOUD_CARD_CLASS,
  CLOUD_CARD_DATE_OPTIONS,
  CLOUD_CARD_ICON_SIZE,
  CLOUD_CARD_ICON_TILE_CLASS,
  CLOUD_CHIP_CLASS,
  CLOUD_CHIP_ICON_SIZE,
} from "./constants";

const META_PLACEHOLDER = "—";

export interface CloudFileActions {
  onPreview: () => void;
  onDownload: () => void;
  onLocate: (() => void) | null;
}

function CardAction(props: { label: string; onClick: () => void; children: ReactNode }) {
  const run = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    props.onClick();
  };
  return (
    <button
      type="button"
      onClick={run}
      className={CLOUD_CARD_ACTION_CLASS}
      title={props.label}
      aria-label={props.label}
    >
      {props.children}
    </button>
  );
}

function updatedText(value: string | null | undefined): string {
  if (!value) return META_PLACEHOLDER;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return META_PLACEHOLDER;
  return formatDateTime(date, getLocale(), CLOUD_CARD_DATE_OPTIONS);
}

export function CloudFileCard({
  object,
  actions,
}: {
  object: StorageObjectDetail;
  actions: CloudFileActions;
}) {
  const { t } = useTranslation("kb");
  const ext = extension(object.name);
  const kind = ext ? ext.toUpperCase() : object.mime_type || META_PLACEHOLDER;
  const meta = [formatBytes(object.size_bytes), kind, updatedText(object.updated_at)].join(" · ");
  return (
    <span className={CLOUD_CARD_CLASS} data-testid="cloud-file-card">
      <span className={CLOUD_CARD_ICON_TILE_CLASS}>
        <FileIcon fileName={object.name} size={CLOUD_CARD_ICON_SIZE} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body font-medium text-fg" title={object.name}>
          {object.name}
        </span>
        <span className="truncate text-caption text-fg-muted">{meta}</span>
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        <CardAction label={t("cloud.link.preview")} onClick={actions.onPreview}>
          <Eye size={CLOUD_CARD_ACTION_ICON_SIZE} />
        </CardAction>
        <CardAction label={t("cloud.download.action")} onClick={actions.onDownload}>
          <Download size={CLOUD_CARD_ACTION_ICON_SIZE} />
        </CardAction>
        {actions.onLocate ? (
          <CardAction label={t("cloud.link.locate")} onClick={actions.onLocate}>
            <FolderSearch size={CLOUD_CARD_ACTION_ICON_SIZE} />
          </CardAction>
        ) : null}
      </span>
    </span>
  );
}

export function CloudFileChip({
  object,
  onPreview,
}: {
  object: StorageObjectDetail;
  onPreview: () => void;
}) {
  const { t } = useTranslation("kb");
  return (
    <button
      type="button"
      data-testid="cloud-file-chip"
      onClick={(event) => {
        event.preventDefault();
        onPreview();
      }}
      className={CLOUD_CHIP_CLASS}
      title={t("cloud.link.preview")}
    >
      <FileIcon fileName={object.name} size={CLOUD_CHIP_ICON_SIZE} />
      <span className="truncate">{object.name}</span>
    </button>
  );
}
