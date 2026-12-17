/**
 * 生图卡底部的提示词浮层（Q-284）：悬停或键盘聚焦时浮出，默认最多两行，截断处由 line-clamp 补省略号。
 *
 * 提示词被截断时可点（鼠标手型、键盘 Tab 聚焦后 Enter / 空格）：原地展开全文，再点一次收起，Esc 也能收起。
 * 生成中、已成图都能展开。展开后浮层铺满图片区，文字从底部往上排，超出时在浮层里滚动；鼠标移开也不收。
 * 成图后右侧另有一个「在查看器中看」的小按钮：打开查看器定位到第一张，底部说明区显示模型与提示词全文。
 * 浮层与缩略图按钮是兄弟节点，不嵌套 button；点击不冒泡，不会被当成「点图片」。外层渐变不接收指针，
 * 点渐变留白仍是点图片。
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type SyntheticEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { threadIdOfNode } from "../../../features/chat/composerInsert";
import type { MediaCaption } from "../../../features/media/viewer/mediaViewerTypes";
import { Maximize2 } from "../../../shared/ui/icons";
import { TOOL_ICON_SIZE_SMALL } from "../constants";
import { openImageLightbox } from "../imageLightboxStore";
import { imageFileName } from "./toolImages";
import { TOOL_IMAGE_HIDE_WHEN_ANY_FAILED_CLASS } from "./toolImageLayout";

/** 图片失败收成一行提示时隐藏，免得压住文字；里面的提示词聚焦时也浮出。 */
const OVERLAY_BASE_CLASS = `pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-1 rounded-b-lg px-2 pb-1.5 text-micro text-on-scrim transition-opacity ${TOOL_IMAGE_HIDE_WHEN_ANY_FAILED_CLASS}`;
const OVERLAY_COLLAPSED_CLASS = `${OVERLAY_BASE_CLASS} bg-gradient-to-t from-scrim to-transparent pt-4 opacity-0 group-hover/image-tool:opacity-100 focus-within:opacity-100`;
/** 展开：铺满图片区、实底，鼠标移开也保持显示。 */
const OVERLAY_EXPANDED_CLASS = `${OVERLAY_BASE_CLASS} top-0 rounded-t-lg bg-scrim pt-2 opacity-100`;
const TEXT_CLASS = "min-w-0 flex-1 break-words";
const TEXT_CLAMP_CLASS = `${TEXT_CLASS} line-clamp-2`;
/** 展开后的全文：最高到浮层顶，超出在里面滚，滚动不带动对话区。 */
const TEXT_EXPANDED_CLASS = `${TEXT_CLASS} pointer-events-auto max-h-full overflow-y-auto overscroll-contain whitespace-pre-wrap`;
const TOGGLE_CLASS =
  "pointer-events-auto cursor-pointer rounded outline-none focus-visible:ring-1 focus-visible:ring-on-scrim";
const OPEN_BUTTON_CLASS =
  "pointer-events-auto mb-0.5 flex shrink-0 cursor-pointer items-center rounded opacity-70 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-on-scrim";

export const CREATIVE_PROMPT_TEST_ID = "creative-prompt-overlay";
export const CREATIVE_PROMPT_TOGGLE_TEST_ID = "creative-prompt-toggle";
export const CREATIVE_PROMPT_OPEN_TEST_ID = "creative-prompt-open";

/** 两行截断时是否真的截掉了内容（scrollHeight 比可见高度高出 1px 以上）。 */
function isClamped(element: HTMLElement): boolean {
  return element.scrollHeight > element.clientHeight + 1;
}

function isActivationKey(key: string): boolean {
  return key === "Enter" || key === " ";
}

export function CreativePromptOverlay({
  caption,
  path,
}: {
  caption: MediaCaption;
  /** 点开查看器时定位的那张（多张取第一张）；还没有成图时为空，只能原地展开。 */
  path?: string;
}) {
  const { t } = useTranslation("chat");
  const textRef = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);

  // 收起态才量：展开后没有 line-clamp，量出来恒为不截断。宽度变了（换栏宽、成图替换占位）重新量。
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element || expanded) return;
    const measure = () => setClamped(isClamped(element));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, caption.prompt]);

  const toggleable = expanded || clamped;
  const toggle = (event: SyntheticEvent<HTMLElement>) => {
    event.stopPropagation();
    setExpanded((value) => !value);
  };
  const onToggleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
      return;
    }
    if (!isActivationKey(event.key)) return;
    event.preventDefault();
    toggle(event);
  };
  // 展开后在全文里拖选文字时不收起：有选区就不当成点击。
  const onToggleClick = (event: MouseEvent<HTMLElement>) => {
    if (expanded && window.getSelection()?.toString()) {
      event.stopPropagation();
      return;
    }
    toggle(event);
  };

  const open = (event: SyntheticEvent<HTMLElement>) => {
    event.stopPropagation();
    if (!path) return;
    openImageLightbox({
      path,
      name: imageFileName(path),
      threadId: threadIdOfNode(event.currentTarget),
      caption,
    });
  };
  const onOpenKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!isActivationKey(event.key)) return;
    event.preventDefault();
    open(event);
  };
  const openLabel = t("tool.viewFullPrompt");

  return (
    <div
      data-testid={CREATIVE_PROMPT_TEST_ID}
      data-expanded={expanded ? "" : undefined}
      className={expanded ? OVERLAY_EXPANDED_CLASS : OVERLAY_COLLAPSED_CLASS}
    >
      <span
        ref={textRef}
        data-testid={CREATIVE_PROMPT_TOGGLE_TEST_ID}
        {...(toggleable
          ? {
              role: "button",
              tabIndex: 0,
              "aria-expanded": expanded,
              onClick: onToggleClick,
              onKeyDown: onToggleKeyDown,
            }
          : {})}
        className={`${expanded ? TEXT_EXPANDED_CLASS : TEXT_CLAMP_CLASS} ${toggleable ? TOGGLE_CLASS : ""}`}
      >
        {caption.prompt}
      </span>
      {path && (
        <span
          role="button"
          tabIndex={0}
          aria-label={openLabel}
          title={openLabel}
          data-testid={CREATIVE_PROMPT_OPEN_TEST_ID}
          className={OPEN_BUTTON_CLASS}
          onClick={open}
          onKeyDown={onOpenKeyDown}
        >
          <Maximize2 size={TOOL_ICON_SIZE_SMALL} aria-hidden />
        </span>
      )}
    </div>
  );
}
