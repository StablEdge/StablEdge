/**
 * 知识库云盘链接：`[文件名](stabledge-cloud://object/<uuid>)`。
 *
 * 与 sidecar `python/app/knowledge/drive_constants.py` 的 `CLOUD_LINK_SCHEME` /
 * `CLOUD_LINK_OBJECT_PREFIX` 两端值必须一致。uuid 为 32 位十六进制，非法时按普通文本处理。
 */

export const CLOUD_LINK_SCHEME = "stabledge-cloud";
export const CLOUD_LINK_OBJECT_PREFIX = `${CLOUD_LINK_SCHEME}://object/`;
export const CLOUD_LINK_UUID_RE = /^[0-9a-f]{32}$/i;

/** 链接单独成段（父节点是段落、没有其它非空白兄弟）时显示卡片，否则显示 chip。 */
export const CLOUD_LINK_PARAGRAPH_TAG = "p";

/** 元数据（§5.11）在本页内的缓存时长：同一篇文档反复引用同一文件时只取一次。 */
export const CLOUD_META_CACHE_TTL_MS = 5 * 60_000;

/** 「在云盘中定位」沿 parent_uuid 向上找目录链的最大层数，防止异常数据成环。 */
export const CLOUD_LOCATE_MAX_DEPTH = 32;

/** 下载结果提醒：id 前缀与停留时长。 */
export const CLOUD_DOWNLOAD_TOAST_ID_PREFIX = "cloud-drive-download:";
export const CLOUD_DOWNLOAD_TOAST_MS = 6000;

export const CLOUD_CARD_ICON_SIZE = 22;
export const CLOUD_CHIP_ICON_SIZE = 14;
export const CLOUD_CARD_ACTION_ICON_SIZE = 15;

/** 卡片外形沿用 ArtifactCard；在 `<p>` 里渲染，所以用 span + flex，不能用 div。 */
export const CLOUD_CARD_CLASS =
  "group my-1 flex w-full max-w-xl items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 no-underline transition-[box-shadow,border-color] duration-200 hover:border-brand-border hover:shadow-md";

export const CLOUD_CARD_ICON_TILE_CLASS =
  "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-elevated";

export const CLOUD_CARD_ACTION_CLASS =
  "shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-active hover:text-fg disabled:opacity-40";

export const CLOUD_CHIP_CLASS =
  "inline-flex max-w-full items-center gap-1 rounded-md bg-surface-active px-1.5 py-0.5 align-baseline text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-brand-500";

/** 时间只到分钟，与云盘预览窗一致。 */
export const CLOUD_CARD_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
};
