import type { CodeReference, ContextReference, OfficeReference } from "../../../entities/chat";
import { parseCodeRef, serializeCodeRefMarker } from "./codeReference";
import { parseOfficeRef, serializeOfficeRefMarker } from "./officeReference";
import {
  CONTEXT_REF_ATTR,
  CONTEXT_REF_DATA_ATTR,
  parseContextRef,
  serializeContextRefMarker,
} from "./contextReference";
import { serializeFileMarker } from "./fileMarker";
import {
  EXCERPT_REF_ATTR,
  parseExcerptRef,
  serializeExcerptMarker,
} from "../../../features/side-ask/excerptReference";
import {
  TERMINAL_REF_ATTR,
  parseTerminalRef,
  serializeTerminalMarker,
} from "../../../features/terminal-workspace/selection/terminalReference";
import {
  parseAnnotationRef,
  serializeAnnotationMarker,
} from "../../../features/editor/markdown-annotations/annotationReference";
import { ANNOTATION_REF_ATTR } from "../../../features/editor/markdown-annotations/constants";
import { htmlAnnotationMarkerOf } from "../../../features/editor/html-annotations/chatMarkers";
import { stripNul } from "../../../shared/format/nulChar";
import { CAPABILITY_REF_DATA_ATTR } from "../../../features/chat/capability-mention/ref/constants";
import {
  parseCapabilityRef,
  serializeCapabilityMarker,
} from "../../../features/chat/capability-mention/ref/capabilityRef";
import { packMarkerOf } from "../../../features/chat/power-pack/ref/packDom";
import { pluginChipMarkerOf } from "../../../features/chat/plugin-chip/pluginChipDom";
import { SKILL_TOKEN_PREFIX } from "./skillToken";
import { stripCaretAnchors } from "../../../features/chat/composer/composerLines";

const SKILL_ATTR = "data-skill-name";
const MENTION_ATTR = "data-mention-user";
/** mention chip 上的同事 user_uuid；旧草稿里的 chip 没有这个属性。 */
const MENTION_UUID_ATTR = "data-mention-uuid";
const FILE_ATTR = "data-file-id";
const FILE_DIRECTORY_ATTR = "data-file-is-directory";
/** 引用 chip 标识属性。 */
const CODE_REF_ATTR = "data-coderef-id";
/** 引用 chip 上承载完整 `CodeReference` JSON 的属性。 */
const CODE_REF_DATA_ATTR = "data-coderef";
/** Office 引用 chip 标识属性。 */
const OFFICE_REF_ATTR = "data-office-ref-id";
/** Office 引用 chip 上承载完整 `OfficeReference` JSON 的属性。 */
const OFFICE_REF_DATA_ATTR = "data-office-ref";

export {
  SKILL_ATTR,
  MENTION_ATTR,
  MENTION_UUID_ATTR,
  FILE_ATTR,
  FILE_DIRECTORY_ATTR,
  CODE_REF_ATTR,
  CODE_REF_DATA_ATTR,
  OFFICE_REF_ATTR,
  OFFICE_REF_DATA_ATTR,
};

const NEWLINE = "\n";

/**
 * 编辑区 DOM → 带 marker 的消息原文。用数组收集片段并记住末尾字符：块级元素前补换行要看
 * 「目前是否已以换行结尾」，在不断 `+=` 的拼接串上反复 `endsWith` 可能触发拍平，上千个 DIV 时退化。
 * 发送、草稿、编辑重发都从这里取正文，在出口统一剥掉 NUL。
 */
export function serializeEditable(el: HTMLElement): string {
  const parts: string[] = [];
  let lastChar = "";
  const push = (piece: string) => {
    if (!piece) return;
    parts.push(piece);
    lastChar = piece[piece.length - 1];
  };
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      // chip 旁的光标锚点只为编辑服务，不进消息正文。
      push(stripCaretAnchors(node.textContent || ""));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const elem = node as HTMLElement;
    if (elem.hasAttribute(SKILL_ATTR)) {
      push(`${SKILL_TOKEN_PREFIX}${elem.getAttribute(SKILL_ATTR)}`);
      return;
    }
    if (elem.hasAttribute(MENTION_ATTR)) {
      push(`@${elem.getAttribute(MENTION_ATTR)}`);
      return;
    }
    if (elem.hasAttribute(CODE_REF_ATTR)) {
      const ref = parseCodeRef(elem.getAttribute(CODE_REF_DATA_ATTR) || "");
      if (ref) push(serializeCodeRefMarker(ref));
      return;
    }
    if (elem.hasAttribute(OFFICE_REF_ATTR)) {
      const ref = parseOfficeRef(elem.getAttribute(OFFICE_REF_DATA_ATTR) || "");
      if (ref) push(serializeOfficeRefMarker(ref));
      return;
    }
    if (elem.hasAttribute(CONTEXT_REF_ATTR)) {
      const ref = parseContextRef(elem.getAttribute(CONTEXT_REF_DATA_ATTR) || "");
      if (ref) push(serializeContextRefMarker(ref));
      return;
    }
    if (elem.hasAttribute(EXCERPT_REF_ATTR)) {
      const ref = parseExcerptRef(elem.getAttribute(EXCERPT_REF_ATTR) || "");
      if (ref) push(serializeExcerptMarker(ref));
      return;
    }
    if (elem.hasAttribute(TERMINAL_REF_ATTR)) {
      const ref = parseTerminalRef(elem.getAttribute(TERMINAL_REF_ATTR) || "");
      if (ref) push(serializeTerminalMarker(ref));
      return;
    }
    if (elem.hasAttribute(ANNOTATION_REF_ATTR)) {
      const ref = parseAnnotationRef(elem.getAttribute(ANNOTATION_REF_ATTR) || "");
      if (ref) push(serializeAnnotationMarker(ref));
      return;
    }
    if (elem.hasAttribute(CAPABILITY_REF_DATA_ATTR)) {
      const ref = parseCapabilityRef(elem.getAttribute(CAPABILITY_REF_DATA_ATTR) || "");
      if (ref) push(serializeCapabilityMarker(ref));
      return;
    }
    const packMarker = packMarkerOf(elem);
    if (packMarker !== null) {
      push(packMarker);
      return;
    }
    const pluginChipMarker = pluginChipMarkerOf(elem);
    if (pluginChipMarker !== null) {
      push(pluginChipMarker);
      return;
    }
    const htmlAnnotationMarker = htmlAnnotationMarkerOf(elem);
    if (htmlAnnotationMarker !== null) {
      push(htmlAnnotationMarker);
      return;
    }
    if (elem.hasAttribute(FILE_ATTR)) {
      const fileId = elem.getAttribute(FILE_ATTR) || "";
      const fileName = elem.getAttribute("data-file-name") || "";
      const filePath = elem.getAttribute("data-file-path") || "";
      const isDirectory = elem.getAttribute(FILE_DIRECTORY_ATTR) === "true";
      push(serializeFileMarker({ id: fileId, name: fileName, path: filePath, isDirectory }));
      return;
    }
    const tag = elem.tagName;
    if (tag === "BR") {
      push(NEWLINE);
      return;
    }
    if ((tag === "DIV" || tag === "P") && lastChar !== "" && lastChar !== NEWLINE) push(NEWLINE);
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  for (const child of Array.from(el.childNodes)) walk(child);
  return stripNul(parts.join(""));
}

export function placeCursorAfter(node: Node) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function extractChipAttributeValues(el: HTMLElement, attribute: string): string[] {
  const values = Array.from(el.querySelectorAll(`[${attribute}]`))
    .map((node) => node.getAttribute(attribute)?.trim() ?? "")
    .filter(Boolean);
  return [...new Set(values)];
}

/** 只信任自动补全创建的结构化 chip；普通 `#标题` 文本绝不能召唤 Skill。 */
export function extractSkillNamesFromEditable(el: HTMLElement): string[] {
  return extractChipAttributeValues(el, SKILL_ATTR);
}

/** 只信任结构化 mention chip，避免邮箱或普通 `@文本` 被误判为用户提及。 */
export function extractMentionNamesFromEditable(el: HTMLElement): string[] {
  return extractChipAttributeValues(el, MENTION_ATTR);
}

export interface MentionTarget {
  /** 旧草稿里的 chip 没有 uuid，为空串。 */
  user_uuid: string;
  username: string;
  display_name: string;
}

/**
 * 结构化 mention chip 的完整目标（按用户名去重，保留首次出现）。带 uuid 的那些随消息下发
 * `mention_colleagues`（见 colleague-share/send/mentionShare）；本地标记仍只取用户名。
 */
export function extractMentionTargetsFromEditable(root: HTMLElement): MentionTarget[] {
  const out: MentionTarget[] = [];
  const seen = new Set<string>();
  for (const node of Array.from(root.querySelectorAll(`[${MENTION_ATTR}]`))) {
    const username = node.getAttribute(MENTION_ATTR)?.trim() ?? "";
    if (!username || seen.has(username)) continue;
    seen.add(username);
    const label = (node.textContent ?? "").replace(/^@/, "").trim();
    out.push({
      user_uuid: node.getAttribute(MENTION_UUID_ATTR)?.trim() ?? "",
      username,
      display_name: label || username,
    });
  }
  return out;
}

/** 从 contentEditable 中提取全部结构化引用（含快照正文），按出现顺序去重。 */
export function extractCodeReferences(el: HTMLElement): CodeReference[] {
  const out: CodeReference[] = [];
  const seen = new Set<string>();
  for (const node of Array.from(el.querySelectorAll(`[${CODE_REF_ATTR}]`))) {
    const ref = parseCodeRef(node.getAttribute(CODE_REF_DATA_ATTR) || "");
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push(ref);
  }
  return out;
}

/** 从 contentEditable 中提取全部 Office 结构化引用（含选区快照），按出现顺序去重。 */
export function extractOfficeReferences(el: HTMLElement): OfficeReference[] {
  const out: OfficeReference[] = [];
  const seen = new Set<string>();
  for (const node of Array.from(el.querySelectorAll(`[${OFFICE_REF_ATTR}]`))) {
    const ref = parseOfficeRef(node.getAttribute(OFFICE_REF_DATA_ATTR) || "");
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push(ref);
  }
  return out;
}

/** 从 contentEditable 中提取全部工作区对象引用（对话 / 网页 / 子代理），按出现顺序去重。 */
export function extractContextReferences(el: HTMLElement): ContextReference[] {
  const out: ContextReference[] = [];
  const seen = new Set<string>();
  for (const node of Array.from(el.querySelectorAll(`[${CONTEXT_REF_ATTR}]`))) {
    const ref = parseContextRef(node.getAttribute(CONTEXT_REF_DATA_ATTR) || "");
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push(ref);
  }
  return out;
}
