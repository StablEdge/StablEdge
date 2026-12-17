import { tChat } from "../../../i18n/t";
import {
  CHIP_CLOSE_CLASS,
  CHIP_EDITABLE_CLASS,
  CHIP_LABEL_CLASS,
  CHIP_META_CLASS,
  CHIP_NEUTRAL_CLASS,
} from "../../../components/Chat/chatInput/chatInputClasses";
import { formatLineRange } from "../../../components/Chat/chatInput/codeReference";
import { useTerminalStore } from "../../../stores/terminalStore";
import { focusTerminalSession } from "../terminalSessionFocus";
import {
  TERMINAL_REF_ATTR,
  serializeTerminalRef,
  type TerminalReference,
} from "./terminalReference";

/** 中性灰骨架，点主体回到那个终端。 */
export const TERMINAL_REF_CHIP_CLASS = `${CHIP_NEUTRAL_CLASS} cursor-pointer`;
const TOOLTIP_MAX_CHARS = 600;

/** lucide `square-terminal`，与终端标签同一图形语言。 */
const TERMINAL_ICON_SVG_HTML =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/></svg>';

export function terminalRefTitle(ref: TerminalReference): string {
  return ref.title || tChat("terminalRef.untitled");
}

export function terminalRefRange(ref: TerminalReference): string {
  return formatLineRange(ref.lineStart, ref.lineEnd);
}

/** 悬停：归属 + 正文预览；正文没带时说明行数。 */
export function terminalRefTooltip(ref: TerminalReference): string {
  const owner = tChat(ref.owner === "agent" ? "terminalRef.ownerAgent" : "terminalRef.ownerUser");
  const head = `${owner} · ${terminalRefTitle(ref)} · ${terminalRefRange(ref)}`;
  const body = ref.text.trim()
    ? ref.text.length > TOOLTIP_MAX_CHARS
      ? `${ref.text.slice(0, TOOLTIP_MAX_CHARS)}…`
      : ref.text
    : tChat("terminalRef.omitted", { count: ref.lines });
  return `${head}\n${body}`;
}

/** 终端还在就切过去；已关闭的会话点了不动。 */
export function revealTerminalRef(ref: TerminalReference): void {
  const alive = useTerminalStore.getState().sessions.some((s) => s.shell_id === ref.shellId);
  if (alive) focusTerminalSession(ref.shellId);
}

/** 输入框里的终端引用 chip：图标 + 终端名 + 行号 + ×。 */
export function createTerminalRefChip(ref: TerminalReference): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(TERMINAL_REF_ATTR, serializeTerminalRef(ref));
  chip.contentEditable = "false";
  chip.className = `${CHIP_NEUTRAL_CLASS} ${CHIP_EDITABLE_CLASS}`;
  chip.title = terminalRefTooltip(ref);

  const icon = document.createElement("span");
  icon.className = "inline-flex shrink-0 pointer-events-none";
  icon.innerHTML = TERMINAL_ICON_SVG_HTML;
  chip.appendChild(icon);

  const name = document.createElement("span");
  name.className = `${CHIP_LABEL_CLASS} pointer-events-none`;
  name.textContent = terminalRefTitle(ref);
  chip.appendChild(name);

  const meta = document.createElement("span");
  meta.className = `${CHIP_META_CLASS} pointer-events-none`;
  meta.textContent = terminalRefRange(ref);
  chip.appendChild(meta);

  const close = document.createElement("span");
  close.className = CHIP_CLOSE_CLASS;
  close.innerHTML = "&times;";
  chip.appendChild(close);

  chip.addEventListener("click", (event) => {
    if (chip.parentElement?.getAttribute("aria-readonly") === "true") return;
    event.stopPropagation();
    if (event.target === close) {
      const editable = chip.parentElement;
      chip.remove();
      editable?.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    revealTerminalRef(ref);
  });
  return chip;
}
