/**
 * 功力包包裹（命令式 DOM）与从编辑区提取包引用。
 *
 * 视觉：品牌色底的「叠层图标 + 包名 + 成员数」，右下多一道错位描边表示「一叠」；包已被删除时
 * 改虚线框、不显示成员数。输入框与已发气泡画同一套 DOM（气泡侧见 `PackPill`）。
 * 悬停用原生 title 列出成员名，序列化只认 {@link PACK_REF_DATA_ATTR}。
 */
import type { PowerPackRef } from "../../../../entities/chat";
import type { PowerPack } from "../../../../platform/powerPack";
import {
  CHIP_BASE_CLASS,
  CHIP_EDITABLE_CLASS,
  CHIP_OFF_CLASS,
} from "../../../../components/Chat/chatInput/chatInputClasses";
import { CHAT_CHIP_ATTR, type ChatChipKind } from "../../chips/chatChipMarker";
import {
  CAP_CHIP_ICON_CLASS,
  CAP_LABEL_CLASS,
  CAP_STATUS_ICON_CLASS,
} from "../../capability-mention/chip/capabilityChipStyles";
import { PACK_REF_DATA_ATTR } from "../constants";
import { findPowerPack } from "../powerPackStore";
import { dedupePackRefs, packHintKey, parsePackRef, serializePackRef } from "./packRef";

/** 包裹种类（`data-chat-chip` 的值）。 */
export const PACK_CHIP_KIND: ChatChipKind = "pack";
/** 可用的包：品牌色 + 错位描边（跟字色走，深浅色都成立）。 */
export const PACK_CHIP_CLASS = `${CHIP_BASE_CLASS} border-brand-border bg-brand-soft text-brand shadow-[2px_2px_0_-1px_currentColor]`;
/** 成员数小字。 */
export const PACK_COUNT_CLASS = "shrink-0 text-micro tabular-nums opacity-70 pointer-events-none";
/** 悬停提示里成员之间的分隔（中英文界面都成立）。 */
const TITLE_SEPARATOR = " · ";
/** lucide `layers`。 */
const LAYERS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="${CAP_CHIP_ICON_CLASS}"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>`;

/** 包的悬停提示：成员标题依次列出；包不在了时为空（调用方写「已删除」）。 */
export function packMemberSummary(pack: PowerPack | undefined): string {
  return pack
    ? pack.members.map((member) => member.title || member.target).join(TITLE_SEPARATOR)
    : "";
}

function span(className: string, text?: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** 往 `container` 里画包裹内部；`pack` 为 undefined 表示清单里找不到（已删或还没读到）。 */
export function fillPackChip(
  container: HTMLElement,
  ref: PowerPackRef,
  pack: PowerPack | undefined,
): void {
  container.replaceChildren();
  const icon = span(CAP_STATUS_ICON_CLASS);
  icon.innerHTML = LAYERS_SVG;
  container.append(icon, span(CAP_LABEL_CLASS, pack?.name ?? ref.name));
  if (pack) container.append(span(PACK_COUNT_CLASS, String(pack.members.length)));
}

export function packChipClass(pack: PowerPack | undefined, loaded: boolean): string {
  return !pack && loaded ? CHIP_OFF_CLASS : PACK_CHIP_CLASS;
}

/** 输入框包裹：按清单当前状态重画。 */
export function applyPackChipState(chip: HTMLElement, loaded: boolean, missingTitle: string): void {
  const ref = parsePackRef(chip.getAttribute(PACK_REF_DATA_ATTR) ?? "");
  if (!ref) return;
  const pack = findPowerPack(ref.id);
  chip.className = `${packChipClass(pack, loaded)} ${CHIP_EDITABLE_CLASS}`;
  chip.title = pack ? packMemberSummary(pack) : loaded ? missingTitle : "";
  fillPackChip(chip, ref, pack);
}

export function createPackChip(ref: PowerPackRef): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(PACK_REF_DATA_ATTR, serializePackRef(ref));
  chip.setAttribute(CHAT_CHIP_ATTR, PACK_CHIP_KIND);
  chip.contentEditable = "false";
  const pack = findPowerPack(ref.id);
  chip.className = `${PACK_CHIP_CLASS} ${CHIP_EDITABLE_CLASS}`;
  chip.title = packMemberSummary(pack);
  fillPackChip(chip, ref, pack);
  return chip;
}

/** 编辑区里的包 chip，按出现顺序去重（最多 4 个）。手打 / 粘贴成文本的 marker 不在其列。 */
export function extractPackRefsFromEditable(el: HTMLElement): PowerPackRef[] {
  const refs = Array.from(el.querySelectorAll(`[${PACK_REF_DATA_ATTR}]`)).flatMap((node) => {
    const ref = parsePackRef(node.getAttribute(PACK_REF_DATA_ATTR) ?? "");
    return ref ? [ref] : [];
  });
  return dedupePackRefs(refs);
}

/** 编辑区里包 chip 的回填键（并进 `ChipHints.capabilities`）。 */
export function extractPackHintKeysFromEditable(el: HTMLElement): string[] {
  return extractPackRefsFromEditable(el).map(packHintKey);
}
