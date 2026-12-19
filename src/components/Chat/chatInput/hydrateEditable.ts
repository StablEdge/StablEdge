/**
 * 把消息文本还原成 contentEditable 的 DOM（文本 + chip），用于"编辑已发送气泡"
 * 时把内联 marker 重新变回 chip，而不是裸文本。
 *
 * 文件与引用使用无歧义的 `<...>` marker，可以安全还原。`#skill` / `@mention`
 * 与普通 Markdown 标题、邮箱文本无法仅凭字符串区分：只有发送时记下的技能名 / 提及名
 * （`ChipHints`，来自用户片段 metadata）才还原成 chip，其余一律保持纯文本，
 * 不得静默恢复成可执行 chip。
 */
import {
  createFileChip,
  createMentionChip,
  createSkillChip,
  createCodeReferenceChip,
  createOfficeReferenceChip,
  type AttachedFile,
} from "./chipFactory";
import { parseCodeRefMarker, codeReferenceFromMarker } from "./codeReference";
import { parseOfficeRefMarker } from "./officeReference";
import { parseContextRefMarker } from "./contextReference";
import { createContextReferenceChip } from "./contextReferenceChip";
import { parseFileMarker } from "./fileMarker";
import { SKILL_TOKEN_PREFIX } from "./skillToken";
import {
  extractMentionNamesFromEditable,
  extractSkillNamesFromEditable,
} from "./serializeEditable";
import { parseExcerptMarker } from "../../../features/side-ask/excerptReference";
import { createExcerptChip } from "../../../features/side-ask/excerptChip";
import { parseTerminalMarker } from "../../../features/terminal-workspace/selection/terminalReference";
import { createTerminalRefChip } from "../../../features/terminal-workspace/selection/terminalRefChip";
import { parseAnnotationMarker } from "../../../features/editor/markdown-annotations/annotationReference";
import { createAnnotationRefChip } from "../../../features/editor/markdown-annotations/annotationRefChip";
import { appendWithHtmlAnnotations } from "../../../features/editor/html-annotations/chatMarkers";
import { CAPABILITY_MARKER_SPLIT_SOURCE } from "../../../features/chat/capability-mention/ref/constants";
import {
  capabilityKey,
  parseCapabilityMarker,
} from "../../../features/chat/capability-mention/ref/capabilityRef";
import {
  createCapabilityChip,
  extractCapabilityKeysFromEditable,
} from "../../../features/chat/capability-mention/ref/capabilityChip";
import { PACK_MARKER_SPLIT_SOURCE } from "../../../features/chat/power-pack/constants";
import { packHintKey, parsePackMarker } from "../../../features/chat/power-pack/ref/packRef";
import {
  createPackChip,
  extractPackHintKeysFromEditable,
} from "../../../features/chat/power-pack/ref/packChip";
import { PLUGIN_CHIP_MARKER_SPLIT_SOURCE } from "../../../features/chat/plugin-chip/constants";
import {
  matchPluginChipHint,
  parsePluginChipMarker,
} from "../../../features/chat/plugin-chip/pluginChipRef";
import { extractPluginChipRefsFromEditable } from "../../../features/chat/plugin-chip/pluginChipDom";
import { createPluginChipForRef } from "../../../features/chat/plugin-chip/pluginChipElement";
import { relinkPluginChipAttachments } from "../../../features/chat/plugin-chip/pluginChipAttachments";
import { withCapabilities, withPluginChips, type ChipHints } from "./chipHints";

// ChipHints 的纯数据部分已下沉到叶子模块 `./chipHints`（断草稿存储经本文件回到 chatStore 的环）；
// 原路径照旧可取。
export {
  META_EXPLICIT_SKILLS,
  META_MENTION_USERS,
  chipHintsFromMetadata,
  chipHintsFromUnknown,
  compactChipHints,
  type ChipHints,
} from "./chipHints";

/** 只解析具有明确边界的引用 / 文件 marker。 */
const TOKEN_RE = new RegExp(
  String.raw`(<office-ref:[^>]+>|<ref:[^>]+>|<file:[^>]+>|<excerpt:[^>]+>|<terminal:[^>]+>|<annotations:[^>]+>|<(?:conversation|page|subagent):[^>]+>|${CAPABILITY_MARKER_SPLIT_SOURCE}|${PACK_MARKER_SPLIT_SOURCE}|${PLUGIN_CHIP_MARKER_SPLIT_SOURCE})`,
  "g",
);

const SKILL_SIGIL = SKILL_TOKEN_PREFIX;
const MENTION_SIGIL = "@";

/** 撤回后把原文交还输入框的回调；`hints` 决定哪些 `#` / `@` 还原成 chip。 */
export type FillInputHandler = (text: string, hints?: ChipHints) => void;

/** 编辑区里当前的技能 / 提及 / 能力 chip：序列化成 token / marker 后靠它们还原。 */
export function chipHintsFromEditable(el: HTMLElement): ChipHints {
  const hints = withCapabilities(
    {
      skills: extractSkillNamesFromEditable(el),
      mentions: extractMentionNamesFromEditable(el),
    },
    [...extractCapabilityKeysFromEditable(el), ...extractPackHintKeysFromEditable(el)],
  );
  return withPluginChips(hints, extractPluginChipRefsFromEditable(el));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 前后都不能紧贴名字字符：`dev@example.com`、`#pdfx` 都不算。长名优先，避免前缀抢先匹配。 */
function hintTokenRegExp(hints: ChipHints | undefined): RegExp | null {
  const tokens = [
    ...(hints?.skills ?? []).map((name) => SKILL_SIGIL + name),
    ...(hints?.mentions ?? []).map((name) => MENTION_SIGIL + name),
  ].sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return null;
  // 不用 lookbehind（macOS 12 的 WebKit 15 不支持）：前一个字符用 `(^|[^\w#@])` 吃进来，
  // 调用方取第 2 组作为 token，并把 lastIndex 退回 token 末字符，等价于不消耗前缀。
  return new RegExp(
    `(^|[^\\w${SKILL_SIGIL}${MENTION_SIGIL}])(${tokens.map(escapeRegExp).join("|")})(?![\\w.-])`,
    "g",
  );
}

function appendTextWithHintChips(
  part: string,
  hintRe: RegExp | null,
  append: (node: Node) => void,
): void {
  if (!hintRe) {
    append(document.createTextNode(part));
    return;
  }
  let last = 0;
  hintRe.lastIndex = 0;
  for (let match = hintRe.exec(part); match; match = hintRe.exec(part)) {
    const token = match[2];
    const index = match.index + match[1].length;
    if (index > last) append(document.createTextNode(part.slice(last, index)));
    const name = token.slice(1);
    append(token.startsWith(SKILL_SIGIL) ? createSkillChip(name) : createMentionChip(name, name));
    last = index + token.length;
    // token 末字符可能就是下一个 token 合法的前导字符（如 `#a)#b`），退回一位重新参与匹配。
    hintRe.lastIndex = Math.max(last - 1, match.index + 1);
  }
  if (last < part.length) append(document.createTextNode(part.slice(last)));
}

/**
 * 用 `text` 重建 `el` 的内容（先清空）。返回从 `<file:...>` marker 还原出的附件列表，
 * 供调用方同步编辑态的附件状态（图片附件重发需要）。
 */
export function hydrateEditable(el: HTMLElement, text: string, hints?: ChipHints): AttachedFile[] {
  el.replaceChildren();
  const files: AttachedFile[] = [];
  if (!text) return files;

  const append = (node: Node) => el.appendChild(node);
  const hintRe = hintTokenRegExp(hints);
  const capabilityHints = new Set(hints?.capabilities ?? []);

  for (const part of text.split(TOKEN_RE)) {
    if (!part) continue;

    if (part.startsWith("<ref:") && part.endsWith(">")) {
      const m = parseCodeRefMarker(part);
      if (m) {
        append(createCodeReferenceChip(codeReferenceFromMarker(m)));
        continue;
      }
    }
    if (part.startsWith("<office-ref:") && part.endsWith(">")) {
      const ref = parseOfficeRefMarker(part);
      if (ref) {
        append(createOfficeReferenceChip(ref));
        continue;
      }
    }
    const excerpt = parseExcerptMarker(part);
    if (excerpt) {
      append(createExcerptChip(excerpt));
      continue;
    }
    const terminalRef = parseTerminalMarker(part);
    if (terminalRef) {
      append(createTerminalRefChip(terminalRef));
      continue;
    }
    const annotationRef = parseAnnotationMarker(part);
    if (annotationRef) {
      append(createAnnotationRefChip(annotationRef));
      continue;
    }
    const contextRef = parseContextRefMarker(part);
    if (contextRef) {
      append(createContextReferenceChip(contextRef));
      continue;
    }
    // 手打 / 粘贴的能力 marker 保持文本：只有发送时确实是 chip 的才还原，避免文本变成可点名的引用。
    const capabilityRef = parseCapabilityMarker(part);
    if (capabilityRef && capabilityHints.has(capabilityKey(capabilityRef))) {
      append(createCapabilityChip(capabilityRef));
      continue;
    }
    const packRef = parsePackMarker(part);
    if (packRef && capabilityHints.has(packHintKey(packRef))) {
      append(createPackChip(packRef));
      continue;
    }
    const pluginChipParsed = parsePluginChipMarker(part);
    const pluginChipRef =
      pluginChipParsed && matchPluginChipHint(pluginChipParsed, hints?.pluginChips);
    if (pluginChipRef) {
      append(createPluginChipForRef(pluginChipRef));
      continue;
    }
    const fileMarker = parseFileMarker(part);
    if (fileMarker) {
      const af: AttachedFile = {
        id: fileMarker.id,
        name: fileMarker.name,
        size: 0,
        path: fileMarker.path,
        isDirectory: fileMarker.isDirectory,
      };
      files.push(af);
      append(createFileChip(af));
      continue;
    }

    appendWithHtmlAnnotations(part, append, (text) =>
      appendTextWithHintChips(text, hintRe, append),
    );
  }
  // 插件包裹带来的附件接回所属包裹（删包裹时一并删）。
  relinkPluginChipAttachments(el, files);
  return files;
}
