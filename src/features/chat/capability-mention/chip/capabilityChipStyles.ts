/**
 * 「/」能力包裹（插件圆球 / MCP 服务 / MCP 工具 / CLI）的视觉常量：输入框命令式 DOM 与
 * 气泡 React 共用同一份 class 与图标，两边画出来的包裹一模一样。
 *
 * 图标是 lucide 0.468 的原始路径（与 `lucide-react` 同一套），命令式 DOM 里不能挂 React 组件，
 * 所以这里存 SVG 字符串；气泡侧也用同一份字符串，避免两套图形分叉。
 */
import {
  CHIP_CLI_CLASS,
  CHIP_EDITABLE_CLASS,
  CHIP_LABEL_CLASS,
  CHIP_MCP_CLASS,
  CHIP_META_CLASS,
  CHIP_OFF_CLASS,
  CHIP_PLUGIN_ORB_CLASS,
} from "../../../../components/Chat/chatInput/chatInputClasses";

/** 能力包裹在 DOM 上的状态标记（`ok` / `warn` / `off`），样式与同步逻辑都按它比较。 */
export const CAPABILITY_CHIP_STATE_ATTR = "data-cap-state";

/** lucide 图形（只含 path，不含外层 svg）。 */
export const CAPABILITY_ICON_PATHS = {
  server:
    '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  blocks:
    '<rect width="7" height="7" x="14" y="3" rx="1"/><path d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3"/>',
  circleAlert:
    '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
  triangleAlert:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  unplug:
    '<path d="m19 5 3-3"/><path d="m2 22 3-3"/><path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z"/><path d="M7.5 13.5 10 11"/><path d="M10.5 16.5 13 14"/><path d="m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z"/>',
  bang: '<path d="M12 5v9"/><path d="M12 19h.01"/>',
} as const;
export type CapabilityIconName = keyof typeof CAPABILITY_ICON_PATHS;

/** 包裹内图标的线宽；插件角标里的「!」更粗，缩小后仍看得清。 */
const ICON_STROKE_WIDTH = 2;
export const BADGE_ICON_STROKE_WIDTH = 3;

/** 完整 svg 字符串；尺寸走 class（rem），跟随全局字号缩放。 */
export function capabilityIconSvg(
  name: CapabilityIconName,
  className: string,
  strokeWidth: number = ICON_STROKE_WIDTH,
): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="${className}">${CAPABILITY_ICON_PATHS[name]}</svg>`;
}

/** 包裹里的类型图标与状态小图标：12px。 */
export const CAP_CHIP_ICON_CLASS = "size-3 shrink-0 pointer-events-none";
/** 插件圆球兜底的 Blocks：圆球直径的 0.6。 */
export const CAP_ORB_FALLBACK_ICON_CLASS = "size-[0.6em] pointer-events-none";
/** 角标里的「!」：8px。 */
export const CAP_ORB_BADGE_ICON_CLASS = "size-2 pointer-events-none";

/** MCP / CLI 包裹（可用）。 */
export const CAP_MCP_CHIP_CLASS = CHIP_MCP_CLASS;
export const CAP_CLI_CHIP_CLASS = CHIP_CLI_CLASS;
/** MCP / CLI 包裹（不可用）：虚线框、浅灰字。 */
export const CAP_OFF_CHIP_CLASS = CHIP_OFF_CLASS;
/** 输入框里的包裹附加 class（整块选中、可拖动）。 */
export const CAP_EDITABLE_CLASS = CHIP_EDITABLE_CLASS;

/** 名字段；CLI 与 MCP 工具名用等宽字。 */
export const CAP_LABEL_CLASS = `${CHIP_LABEL_CLASS} pointer-events-none`;
export const CAP_LABEL_MONO_CLASS = `${CAP_LABEL_CLASS} font-mono`;
/** MCP 工具前的「服务器 ›」灰色前缀（meta 段，透明度 0.7）。 */
export const CAP_META_CLASS = `${CHIP_META_CLASS} pointer-events-none`;
export const CAP_META_SEPARATOR = "›";
export const CAP_META_SEPARATOR_CLASS = "shrink-0 text-micro opacity-50 -mx-px pointer-events-none";
/** 状态小图标：灰 = 用不了（跟字色走），琥珀 = 有问题但还能用。 */
export const CAP_STATUS_ICON_CLASS = "inline-flex shrink-0 pointer-events-none";
export const CAP_STATUS_ICON_WARN_CLASS = `${CAP_STATUS_ICON_CLASS} text-warning`;

/** 插件圆球：与图片缩略图同一骨架，只把圆角换成整圆。 */
export const CAP_ORB_CLASS = CHIP_PLUGIN_ORB_CLASS;
/** 圆球内的插件图标：铺满裁圆。 */
export const CAP_ORB_IMG_CLASS = "h-full w-full rounded-full object-cover pointer-events-none";
/** 没有图标时的中性圆底 + Blocks（同 `PluginIcon` 的兜底）。 */
export const CAP_ORB_FALLBACK_CLASS =
  "inline-flex h-full w-full items-center justify-center rounded-full bg-surface-active text-fg-muted pointer-events-none";
/** 不可用的圆球：半透明 + 去色，不画虚线框。 */
export const CAP_ORB_FACE_OFF_CLASS = "opacity-40 grayscale";
/**
 * 右下角状态角标：12px、偏移 4px，和图片删除角标同尺寸；外圈 1.5px 用所在底色，
 * 深浅色都不出黑边（输入框 / 气泡各传自己的 ring 色）。
 */
const CAP_ORB_BADGE_BASE_CLASS =
  "absolute -bottom-1 -right-1 inline-flex size-3 items-center justify-center rounded-full ring-[1.5px] pointer-events-none";
export const CAP_ORB_BADGE_OFF_CLASS = `${CAP_ORB_BADGE_BASE_CLASS} bg-fg-subtle text-surface`;
export const CAP_ORB_BADGE_WARN_CLASS = `${CAP_ORB_BADGE_BASE_CLASS} bg-warning text-on-warning`;
/** 角标外圈：输入框底色 / 气泡底色。 */
export const CAP_ORB_RING_COMPOSER_CLASS = "ring-chat-composer";
export const CAP_ORB_RING_BUBBLE_CLASS = "ring-user-message";
