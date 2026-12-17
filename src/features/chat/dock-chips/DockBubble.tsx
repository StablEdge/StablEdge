import { useRef, type ReactNode } from "react";
import { useOverlayBrowserAvoidance } from "../../../shared/ui/overlay/browserAvoidance";
import {
  DOCK_BUBBLE_ARROW_SIZE,
  DOCK_BUBBLE_BODY_MAX_HEIGHT,
  DOCK_BUBBLE_GAP,
  DOCK_BUBBLE_HEADER_PAD_END,
  DOCK_CHIP_HEIGHT,
  DOCK_CHIP_ICON_GAP,
  DOCK_CHIP_PAD,
} from "./constants";

/** 泡泡表头：标题、次要文字（超长省略）、右侧计数 / 进度 / ↳，以及这一行的全部操作。 */
export interface DockBubbleHeader {
  title: ReactNode;
  secondary?: ReactNode;
  /** 次要文字的完整文本，省略时悬停可看。 */
  secondaryTitle?: string;
  end?: ReactNode;
  actions?: ReactNode;
}

export interface DockBubbleProps {
  id: string;
  label: string;
  icon: ReactNode;
  iconClassName: string;
  header: DockBubbleHeader;
  /** 相对胶囊左边的偏移（宿主已夹在停靠条以内）。 */
  offsetLeft: number;
  width: number;
  /** 尖角中心相对泡泡左边。 */
  arrowLeft: number;
  /** 正文最大高度，超出滚动；缺省 280。 */
  bodyMaxHeight?: number;
  children?: ReactNode;
}

const BUBBLE_CLASS =
  "sd-dockBubble absolute flex cursor-auto flex-col rounded-chat-block border border-line-hairline bg-surface-overlay text-left text-caption font-normal text-fg-secondary shadow-chat-pop";
const ARROW_CLASS =
  "pointer-events-none absolute rotate-45 rounded-br-sm border-b border-r border-line-hairline bg-surface-overlay";

/**
 * 胶囊上方的泡泡：底边离胶囊所在行顶边 10px，带指向胶囊中心的尖角。
 * 挂在胶囊节点里（和胶囊一起计算点外关闭），绝对定位浮在对话区之上，不改变停靠条高度。
 */
export function DockBubble({
  id,
  label,
  icon,
  iconClassName,
  header,
  offsetLeft,
  width,
  arrowLeft,
  bodyMaxHeight = DOCK_BUBBLE_BODY_MAX_HEIGHT,
  children,
}: DockBubbleProps) {
  // 泡泡只在打开时挂载，位置已由宿主夹在停靠条（对话列）以内；和下拉菜单一样，
  // 万一压到内置浏览器（例如列宽比泡泡还窄）才让浏览器让位。
  const bubbleRef = useRef<HTMLDivElement>(null);
  useOverlayBrowserAvoidance(true, { overlayRef: bubbleRef });
  const hasBody = children !== undefined && children !== null && children !== false;
  return (
    <div
      ref={bubbleRef}
      id={id}
      role="dialog"
      aria-label={label}
      className={BUBBLE_CLASS}
      style={{ left: offsetLeft, width, bottom: DOCK_CHIP_HEIGHT + DOCK_BUBBLE_GAP }}
    >
      <div
        className="flex min-w-0 shrink-0 items-center"
        style={{
          height: DOCK_CHIP_HEIGHT,
          gap: DOCK_CHIP_ICON_GAP,
          paddingLeft: DOCK_CHIP_PAD,
          paddingRight: DOCK_BUBBLE_HEADER_PAD_END,
        }}
      >
        <span className={`flex shrink-0 ${iconClassName}`}>{icon}</span>
        <span className="shrink-0 whitespace-nowrap font-medium text-fg">{header.title}</span>
        <span className="min-w-0 flex-1 truncate text-fg-subtle" title={header.secondaryTitle}>
          {header.secondary}
        </span>
        {(header.end || header.actions) && (
          <span
            className="ml-auto flex shrink-0 items-center text-fg-muted"
            style={{ gap: DOCK_CHIP_ICON_GAP }}
          >
            {header.end}
            {header.actions && (
              <span className="ml-1 flex items-center gap-1">{header.actions}</span>
            )}
          </span>
        )}
      </div>
      {hasBody && (
        <div
          className="overflow-y-auto border-t border-chat-divider px-1 py-1"
          style={{ maxHeight: bodyMaxHeight }}
        >
          {children}
        </div>
      )}
      <span
        aria-hidden
        className={ARROW_CLASS}
        style={{
          width: DOCK_BUBBLE_ARROW_SIZE,
          height: DOCK_BUBBLE_ARROW_SIZE,
          left: arrowLeft - DOCK_BUBBLE_ARROW_SIZE / 2,
          bottom: -DOCK_BUBBLE_ARROW_SIZE / 2,
        }}
      />
    </div>
  );
}
