import { useLayoutEffect, useState, type RefObject } from "react";
import { useThemeStore } from "../../../stores/themeStore";
import {
  CHAT_COLUMN_WIDTH_AUTO,
  CHAT_COLUMN_WIDTH_CUSTOM,
  CHAT_COLUMN_WIDTH_FILL,
  CHAT_COLUMN_WIDTH_STANDARD,
  type ChatColumnWidth,
} from "../../../shared/theme/chatLayout";
import { CHAT_STACK_GAP_CLASS } from "../render-window/chatSpacing";
import {
  chatColumnLayoutKey,
  chatFillWidthBucket,
  effectiveChatColumnWidth,
  resolveChatColumnTier,
} from "./chatColumnTier";
import {
  CHAT_COLUMN_CUSTOM_VAR,
  CHAT_NAV_GUTTER_ATTR,
  CHAT_TIER_ATTR,
  type ChatAutoTier,
} from "./constants";
import { findThreadViewRoot, useChatTypography } from "./useChatTypography";
import { useEffectiveChatColumnMode } from "../../theme/store/useThemeLayoutMetrics";

interface ChatColumnState {
  width: ChatColumnWidth;
  /** 铺满档的对话栏宽度分桶、自定义档的设置宽度分桶；其它档为 null。 */
  fillBucket: number | null;
  /** 自定义列宽（px），只在自定义档有意义。 */
  customPx: number;
}

/**
 * 量对话栏自身宽度（消息列表的滚动容器，含内边距）：「自动」据此在标准和宽之间分档，
 * 「铺满」据此给高度缓存分桶。标准 / 宽不量。
 *
 * - 量的是栏本身而不是窗口：侧栏、编辑器、分组、常驻抽屉（它给列表加右外边距）占掉宽度后自动退档。
 * - 不扣问题导航的让位（理由见 CHAT_COLUMN_TIER_MIN_WIDTH_PX），让位在 CSS 的列宽夹取里算。
 * - 宽度为 0（标签保活的 display:none）时保持原值，切回标签不会先退档再进档。
 * - 岛的紧凑模式不限宽，恒为标准档。
 */
function useChatColumnState(
  columnRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): ChatColumnState {
  // 用户没选过档位（默认「自动」）时，用户主题可以指定一档；不写进偏好。
  const mode = useEffectiveChatColumnMode(useThemeStore((s) => s.chatColumnWidth));
  const customPx = useThemeStore((s) => s.chatColumnCustomWidthPx);
  const measuring = enabled && (mode === CHAT_COLUMN_WIDTH_AUTO || mode === CHAT_COLUMN_WIDTH_FILL);
  const [autoTier, setAutoTier] = useState<ChatAutoTier | null>(null);
  const [fillBucket, setFillBucket] = useState<number | null>(null);

  useLayoutEffect(() => {
    const column = columnRef.current;
    setAutoTier(null);
    setFillBucket(null);
    if (!measuring || !column) return;
    const apply = (width: number) => {
      if (!(width > 0)) return;
      if (mode === CHAT_COLUMN_WIDTH_FILL) setFillBucket(chatFillWidthBucket(width));
      else setAutoTier((current) => resolveChatColumnTier(width, current));
    };
    apply(column.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      apply(entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width);
    });
    observer.observe(column);
    return () => observer.disconnect();
  }, [measuring, mode, columnRef]);

  const width = enabled
    ? effectiveChatColumnWidth(mode, mode === CHAT_COLUMN_WIDTH_AUTO ? autoTier : null)
    : CHAT_COLUMN_WIDTH_STANDARD;
  const bucket =
    width === CHAT_COLUMN_WIDTH_FILL
      ? fillBucket
      : width === CHAT_COLUMN_WIDTH_CUSTOM
        ? chatFillWidthBucket(customPx)
        : null;
  return { width, fillBucket: bucket, customPx };
}

/**
 * 在对话视图根节点上挂一个属性（值为空串），条件不成立或卸载时移除。
 * 属性由这里命令式写到根节点上，而不是由 ChatThreadView 在 JSX 里挂：ChatThreadView 已超过
 * 文件行数硬上限，不能再加接线。根节点与输入框也在作用范围内，所以不能只挂在列表上。
 */
function useRootAttribute(
  columnRef: RefObject<HTMLElement | null>,
  attr: string,
  value: string | null,
): void {
  useLayoutEffect(() => {
    const root = findThreadViewRoot(columnRef.current);
    if (!root || value === null) return;
    root.setAttribute(attr, value);
    return () => root.removeAttribute(attr);
  }, [columnRef, attr, value]);
}

/** 同 `useRootAttribute`，写的是根节点行内样式上的 CSS 变量。 */
function useRootStyleVar(
  columnRef: RefObject<HTMLElement | null>,
  name: string,
  value: string | null,
): void {
  useLayoutEffect(() => {
    const root = findThreadViewRoot(columnRef.current);
    if (!root || value === null) return;
    root.style.setProperty(name, value);
    return () => {
      root.style.removeProperty(name);
    };
  }, [columnRef, name, value]);
}

/**
 * 对话区宽度档：标准 / 宽 / 铺满 / 自定义直接用设置值；「自动」量对话栏宽度在标准和宽之间分档。
 * 结果写到对话视图根节点的 `data-chat-tier` 上（标准档不挂），index.css 按属性覆盖列宽；
 * 自定义档另把像素值写到根节点的 `--chat-column-custom`（拖动手柄时由手柄逐帧直接写）。
 */
export function useChatColumnTier(
  columnRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): ChatColumnWidth {
  return useChatColumnTierState(columnRef, enabled).width;
}

function useChatColumnTierState(
  columnRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): ChatColumnState {
  const state = useChatColumnState(columnRef, enabled);
  useRootAttribute(
    columnRef,
    CHAT_TIER_ATTR,
    state.width === CHAT_COLUMN_WIDTH_STANDARD ? null : state.width,
  );
  useRootStyleVar(
    columnRef,
    CHAT_COLUMN_CUSTOM_VAR,
    state.width === CHAT_COLUMN_WIDTH_CUSTOM ? `${state.customPx}px` : null,
  );
  return state;
}

/**
 * 问题导航可见时（且只在可见时）在根节点上挂 `data-chat-nav-gutter`：index.css 让可用宽度
 * 每侧再让出刻度宽 + 间距，所有档位按让完之后的宽度夹取。返回是否让位。
 */
export function useChatNavGutter(
  columnRef: RefObject<HTMLElement | null>,
  navVisible: boolean,
): boolean {
  useRootAttribute(columnRef, CHAT_NAV_GUTTER_ATTR, navVisible ? "" : null);
  return navVisible;
}

/** 消息列表内容列需要的排版信息：作废实测高度用的 key 与内容列的 class。 */
export interface ChatColumnLayout {
  /** 宽度档（铺满档含宽度分桶）、导航让位、对话字号、对话字体拼起来；任一变化轮次高度都会变。 */
  layoutKey: string;
  className: string;
}

/**
 * 内容列的 class：紧凑（岛）模式不限宽；常规模式用 `max-w-chat`，列宽随档位的 CSS 变量变化。
 * 空白对话且问候语贴底时，内容列撑满并把内容压到底部。
 */
export function chatColumnContentClassName(compact: boolean, alignBottom: boolean): string {
  return `${compact ? "max-w-none pt-4" : "max-w-chat mx-auto pt-8"} ${CHAT_STACK_GAP_CLASS} ${
    alignBottom ? "flex min-h-full flex-col justify-end" : ""
  }`;
}

/**
 * 消息列表用：宽度档（紧凑模式恒为标准档）、问题导航让位（紧凑模式不限宽，不让位）、
 * 对话字体字号，以及内容列的 class。
 */
export function useChatColumn(
  columnRef: RefObject<HTMLElement | null>,
  compact: boolean,
  alignBottom: boolean,
  navVisible = false,
): ChatColumnLayout {
  const { width, fillBucket } = useChatColumnTierState(columnRef, !compact);
  const navGutter = useChatNavGutter(columnRef, !compact && navVisible);
  const typographyKey = useChatTypography(columnRef);
  return {
    layoutKey: chatColumnLayoutKey(width, fillBucket, navGutter, typographyKey),
    className: chatColumnContentClassName(compact, alignBottom),
  };
}
