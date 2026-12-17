/**
 * 工作区对象引用 chip 的呈现单元：颜色、图标、contentEditable 内的命令式 DOM。
 *
 * 与 `chipFactory.ts` 的文件 / 代码引用 chip 同一套骨架（图标 + 名称 + 关闭），
 * 颜色按种类固定（对话 / 网页 / 子代理各一色），气泡侧 `ContextReferencePill`
 * 复用 {@link contextRefChipStyle} / {@link CONTEXT_REF_ICON_SVG_HTML} 保证两处一致。
 */
import type { CSSProperties } from "react";
import type { ContextReference, ContextReferenceKind } from "../../../entities/chat";
import { chipTint } from "../fileChipStyles";
import {
  CONTEXT_REF_ATTR,
  CONTEXT_REF_CLOSE_ATTR,
  CONTEXT_REF_DATA_ATTR,
  serializeContextRef,
} from "./contextReference";
import {
  CHIP_BASE_CLASS,
  CHIP_CLOSE_CLASS,
  CHIP_EDITABLE_CLASS,
  CHIP_LABEL_CLASS,
} from "./chatInputClasses";

/** 种类 → 主色（对话紫、网页青、子代理品牌蓝；黄色只留给提醒）。 */
export const CONTEXT_REF_COLORS: Record<ContextReferenceKind, string> = {
  conversation: "#7c3aed",
  web_page: "#0891b2",
  sub_agent: "var(--wna-primary)",
};

const LUCIDE_SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';

/** 种类 → 图标 SVG HTML（lucide `message-square` / `globe` / `bot`，与标签栏同一图形语言）。 */
export const CONTEXT_REF_ICON_SVG_HTML: Record<ContextReferenceKind, string> = {
  conversation: `${LUCIDE_SVG_OPEN}<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
  web_page: `${LUCIDE_SVG_OPEN}<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`,
  sub_agent: `${LUCIDE_SVG_OPEN}<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>`,
};

export type ContextRefChipStyle = Pick<CSSProperties, "backgroundColor" | "borderColor" | "color">;

/** 引用 chip / pill 的唯一颜色入口（与 `coloredFileChipStyle` 同口径的透明度）。 */
export function contextRefChipStyle(kind: ContextReferenceKind): ContextRefChipStyle {
  return chipTint(CONTEXT_REF_COLORS[kind]);
}

/** chip 悬停提示：网页显示 URL，对话 / 子代理显示"标题 · id"。 */
export function contextRefTooltip(ref: ContextReference): string {
  return ref.kind === "web_page" ? ref.target : `${ref.title} · ${ref.target}`;
}

/** 图标节点：网页引用有 favicon 用 favicon（浅色底板），否则用种类图标。 */
function createIconNode(ref: ContextReference): HTMLSpanElement {
  const wrap = document.createElement("span");
  wrap.className = "inline-flex shrink-0 items-center justify-center pointer-events-none";
  if (ref.kind === "web_page" && ref.icon) {
    const img = document.createElement("img");
    img.src = ref.icon;
    img.alt = "";
    img.draggable = false;
    img.className = "h-3.5 w-3.5 rounded-sm bg-preview-paper object-contain";
    img.onerror = () => {
      wrap.innerHTML = CONTEXT_REF_ICON_SVG_HTML[ref.kind];
    };
    wrap.appendChild(img);
    return wrap;
  }
  wrap.innerHTML = CONTEXT_REF_ICON_SVG_HTML[ref.kind];
  return wrap;
}

/** 输入框内的引用 chip：图标 + 标题 + 关闭。点击主体的跳转由输入框侧按种类处理。 */
export function createContextReferenceChip(ref: ContextReference): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(CONTEXT_REF_ATTR, ref.id);
  chip.setAttribute(CONTEXT_REF_DATA_ATTR, serializeContextRef(ref));
  chip.contentEditable = "false";
  chip.className = `${CHIP_BASE_CLASS} ${CHIP_EDITABLE_CLASS}`;
  Object.assign(chip.style, contextRefChipStyle(ref.kind));
  chip.title = contextRefTooltip(ref);

  chip.appendChild(createIconNode(ref));

  const nameEl = document.createElement("span");
  nameEl.className = `${CHIP_LABEL_CLASS} pointer-events-none`;
  nameEl.textContent = ref.title;
  chip.appendChild(nameEl);

  const closeEl = document.createElement("span");
  closeEl.className = CHIP_CLOSE_CLASS;
  closeEl.setAttribute(CONTEXT_REF_CLOSE_ATTR, ref.id);
  closeEl.innerHTML = "&times;";
  chip.appendChild(closeEl);

  return chip;
}
