/** 媒体查看器的常量（方案 §3–§5、§11）。 */
import { MAX_DATA_URL_BYTES } from "../../../components/editor/constants";
import { WEB_PLAYABLE_VIDEO_EXTS } from "../../../components/editor/fileTypes";

/** 切换时预读相邻几张。 */
export const MEDIA_VIEWER_PRELOAD_RADIUS = 1;
/** 超过这么多张时隐藏圆点指示，只保留计数。 */
export const MEDIA_VIEWER_MAX_DOTS = 12;
/**
 * 应用内播放的视频上限（Q4）。视频经 `fs_read_as_data_url` 整份读入，
 * 所以直接取 data URL 上限（与宿主 `FS_READ_DATA_URL_MAX_BYTES` 一致），不另写数字。
 */
export const MEDIA_VIDEO_MAX_BYTES = MAX_DATA_URL_BYTES;
/** 图片编辑入口（方案 §6）：查看器顶栏「编辑」与右键「编辑图片」。 */
export const MEDIA_VIEWER_EDIT_ENABLED = true;

/** 没有原名时另存的默认文件名：`image-<时间戳>.png`。 */
export const MEDIA_FALLBACK_NAME_PREFIX = "image-";
export const MEDIA_PNG_EXTENSION = "png";
export const MEDIA_PNG_MIME = "image/png";
/** 没有原名的内联图片在标题栏 / 菜单里显示的名字。 */
export const MEDIA_DEFAULT_IMAGE_NAME = "image";

/** 另存对话框的过滤器（按 kind 取）。名称不翻译：系统对话框里显示扩展名列表即可。 */
export const MEDIA_SAVE_FILTERS = {
  image: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"] }],
  video: [{ name: "Videos", extensions: [...WEB_PLAYABLE_VIDEO_EXTS] }],
  png: [{ name: "PNG", extensions: [MEDIA_PNG_EXTENSION] }],
  jpg: [{ name: "JPEG", extensions: ["jpg", "jpeg"] }],
} as const;

/** 媒体元素上的 data 属性名（右键菜单据此识别）。 */
export const MEDIA_DATA_ATTR = {
  KIND: "data-media-kind",
  PATH: "data-media-path",
  SRC: "data-media-src",
  NAME: "data-media-name",
} as const;

/**
 * 工具栏在图片区的哪一侧：查看态与编辑态共用这一处开关。
 * 舞台和工具栏是同一列里的相邻两行，工具栏不叠在图片上。
 */
export type MediaToolbarPlacement = "bottom" | "top";
export const MEDIA_TOOLBAR_PLACEMENT: MediaToolbarPlacement = "bottom";
/** 工具栏里弹出的菜单朝图片一侧展开，不超出视口。 */
export const MEDIA_OPEN_WITH_MENU_PLACEMENT = {
  bottom: "top-start",
  top: "bottom-start",
} as const satisfies Record<MediaToolbarPlacement, string>;
export const MEDIA_MORE_MENU_PLACEMENT = {
  bottom: "top-end",
  top: "bottom-end",
} as const satisfies Record<MediaToolbarPlacement, string>;

/** 左右切换箭头：舞台左右每侧悬停热区占舞台宽度的比例与下限、淡入时长。 */
export const MEDIA_NAV_HOT_ZONE_RATIO = 0.22;
export const MEDIA_NAV_HOT_ZONE_MIN_PX = 64;
export const MEDIA_NAV_FADE_MS = 150;
/** 箭头按钮边长（与 `h-10 w-10` 一致）。 */
export const MEDIA_NAV_BUTTON_PX = 40;
/** 舞台很窄时两个箭头之间的最小间距：16px，与工具栏离图片下缘的 `pt-4` 同档。 */
export const MEDIA_NAV_PAIR_GAP_PX = 16;
/** 箭头离窗口左右边的最小距离：24px，与工具栏退到底部时离窗口底边的 `pb-6` 同档。 */
export const MEDIA_NAV_VIEWPORT_GAP_PX = 24;
/** 舞台左右内边距（`MEDIA_STAGE_CLASS` 的 `px-4`）：箭头坐标相对舞台内容区，需扣掉这一段。 */
export const MEDIA_STAGE_SIDE_PADDING_PX = 16;
/** 箭头离舞台内容区左右边缘的固定距离：舞台内边距 + 它 = 离窗口边 24px。 */
export const MEDIA_NAV_EDGE_PX = MEDIA_NAV_VIEWPORT_GAP_PX - MEDIA_STAGE_SIDE_PADDING_PX;
/** 触屏等没有悬停的设备：箭头常驻显示。 */
export const MEDIA_HOVER_NONE_QUERY = "(hover: none)";

/** 查看器层级：与原灯箱一致，压在应用浮层之上。 */
export const MEDIA_VIEWER_Z_CLASS = "z-[10000]";
/** 编辑模式里的「放弃修改？」确认框：压在查看器之上。 */
export const MEDIA_EDIT_CONFIRM_Z_CLASS = "z-[10001]";
/**
 * 工具栏按钮的轻提示（HoverTip）：要压在查看器之上（否则落在遮罩下面被虚化看不见），
 * 也要压在「更多」菜单（右键菜单层 z-[10001]）之上。
 */
export const MEDIA_TIP_Z_CLASS = "z-[10002]";

/** 另存 / 复制结果提示：同一类提示只保留一条，几秒后自动消失。 */
export const MEDIA_TOAST_ID_PREFIX = "media:";
export const MEDIA_TOAST_MS = 4000;

/** 失败提示的种类：查看器开着时进错误条，否则作为提示 id 的后缀（同类只留一条）。 */
export const MEDIA_FAILURE_KIND = {
  SAVE: "saveFailed",
  ATTACH: "attachFailed",
  OPEN: "openFailed",
  CONVERT: "convertFailed",
} as const;
export type MediaFailureKind = (typeof MEDIA_FAILURE_KIND)[keyof typeof MEDIA_FAILURE_KIND];

/** 文案命名空间与前缀（`chat:mediaViewer.*`、`chat:mediaMenu.*`）。 */
export const MEDIA_I18N_NS = "chat";

/** 键位。 */
export const MEDIA_VIEWER_KEY = {
  PREV: "ArrowLeft",
  NEXT: "ArrowRight",
  CLOSE: "Escape",
  FIT: "0",
} as const;
