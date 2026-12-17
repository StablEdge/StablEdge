import type { ReactNode } from "react";
import { ImageFilePill } from "./chatInput/ImageFilePill";
import { CodeRefChip, FileChip, MentionChip, OfficeRefChip, SkillChip } from "./UserMessageChips";
import { normalizeRemoteAttachmentMarkers } from "./chatInput/remoteAttachmentMarkers";
import { resolveFileKind } from "./fileKindUtils";
import { findCodeRanges, isMentionAt } from "./userMentionBoundary";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { coloredFileChipStyle } from "./fileChipStyles";
import {
  CHIP_BASE_CLASS,
  CHIP_LABEL_CLASS,
  parseCodeRefMarker,
  parseFileMarker,
  parseOfficeRefMarker,
  parseContextRefMarker,
  SKILL_TOKEN_PREFIX,
} from "./chatInput";
import { ContextReferencePill } from "./ContextReferencePill";
import { ExcerptPill } from "../../features/side-ask/ExcerptPill";
import { parseExcerptMarker } from "../../features/side-ask/excerptReference";
import { TerminalRefPill } from "../../features/terminal-workspace/selection/TerminalRefPill";
import { parseTerminalMarker } from "../../features/terminal-workspace/selection/terminalReference";
import { AnnotationRefPill } from "../../features/editor/markdown-annotations/AnnotationRefPill";
import { parseAnnotationMarker } from "../../features/editor/markdown-annotations/annotationReference";
import { HtmlAnnotationPill } from "../../features/editor/html-annotations/HtmlAnnotationPill";
import {
  HTML_ANNOTATION_SPLIT_SOURCE,
  htmlAnnotationOfPart,
} from "../../features/editor/html-annotations/chatMarkers";
import { isInlineVideoPath } from "../../features/media/viewer/mediaSource";
import { VideoFileChip } from "../../features/media/viewer/VideoFileChip";
import { CapabilityPill } from "../../features/chat/capability-mention/chip/CapabilityPill";
import { parseCapabilityMarker } from "../../features/chat/capability-mention/ref/capabilityRef";
import { CAPABILITY_MARKER_SPLIT_SOURCE } from "../../features/chat/capability-mention/ref/constants";
import { PackPill } from "../../features/chat/power-pack/ref/PackPill";
import { parsePackMarker } from "../../features/chat/power-pack/ref/packRef";
import { PACK_MARKER_SPLIT_SOURCE } from "../../features/chat/power-pack/constants";
import { PluginChipPill } from "../../features/chat/plugin-chip/PluginChipPill";
import { parsePluginChipMarker } from "../../features/chat/plugin-chip/pluginChipRef";
import { PLUGIN_CHIP_MARKER_SPLIT_SOURCE } from "../../features/chat/plugin-chip/constants";

// 插件技能名是 `plugin.<插件 id>` 这类带点的名字；点只能出现在段与段之间，
// 句末的 `#pptx。`/`#pptx.` 不能把标点吞进 chip。正文里的技能仍是 `#name`（内部协议，
// 新旧消息同一格式），chip 上显示的是输入框触发字符 `/`，见 `chatInput/skillToken.ts`。
const SKILL_NAME_SOURCE = String.raw`[\w-]+(?:\.[\w-]+)*`;
const SKILL_CHIP_RE = new RegExp(`^${SKILL_TOKEN_PREFIX}(${SKILL_NAME_SOURCE})$`);
const MENTION_CHIP_RE = /^@([\w.-]+)$/;
const USER_CONTENT_SPLIT_RE = new RegExp(
  String.raw`(${SKILL_TOKEN_PREFIX}${SKILL_NAME_SOURCE}|@[\w.-]+|<office-ref:[^>]+>|<ref:[^>]+>|<file:[^>]+>|<excerpt:[^>]+>|<terminal:[^>]+>|<annotations:[^>]+>|${HTML_ANNOTATION_SPLIT_SOURCE}|<(?:conversation|page|subagent):[^>]+>|${CAPABILITY_MARKER_SPLIT_SOURCE}|${PACK_MARKER_SPLIT_SOURCE}|${PLUGIN_CHIP_MARKER_SPLIT_SOURCE})`,
  "g",
);

export function renderUserContent(text: string): ReactNode {
  text = normalizeRemoteAttachmentMarkers(text);
  const parts = text.split(USER_CONTENT_SPLIT_RE);
  if (parts.length === 1) return text;
  const codeRanges = findCodeRanges(text);
  let offset = 0;
  return parts.map((part, i) => {
    const start = offset;
    offset += part.length;
    const skillMatch = part.match(SKILL_CHIP_RE);
    if (skillMatch) return <SkillChip key={i} name={skillMatch[1]} />;
    // 邮箱、user@host、代码块（含专注的终端输出块）里的 @ 不是提及，见 userMentionBoundary。
    // 没有 UB 服务的形态（Me）没有同事，@ 一律按普通文字显示。
    const mentionMatch = BUILD_CAPS.UB_SERVICES ? part.match(MENTION_CHIP_RE) : null;
    if (mentionMatch && isMentionAt(text, start, codeRanges)) {
      return <MentionChip key={i} name={mentionMatch[1]} />;
    }
    if (part.startsWith("<ref:") && part.endsWith(">")) {
      const ref = parseCodeRefMarker(part);
      if (ref) return <CodeRefChip key={i} reference={ref} />;
    }
    if (part.startsWith("<office-ref:") && part.endsWith(">")) {
      const ref = parseOfficeRefMarker(part);
      if (ref) return <OfficeRefChip key={i} reference={ref} />;
    }
    const excerpt = parseExcerptMarker(part);
    if (excerpt) return <ExcerptPill key={i} reference={excerpt} />;
    const terminalRef = parseTerminalMarker(part);
    if (terminalRef) return <TerminalRefPill key={i} reference={terminalRef} />;
    const annotationRef = parseAnnotationMarker(part);
    if (annotationRef) return <AnnotationRefPill key={i} reference={annotationRef} />;
    const htmlAnnotation = htmlAnnotationOfPart(part);
    if (htmlAnnotation) return <HtmlAnnotationPill key={i} annotation={htmlAnnotation} />;
    const contextRef = parseContextRefMarker(part);
    if (contextRef) return <ContextReferencePill key={i} reference={contextRef} />;
    const capabilityRef = parseCapabilityMarker(part);
    if (capabilityRef) return <CapabilityPill key={i} reference={capabilityRef} />;
    const packRef = parsePackMarker(part);
    if (packRef) return <PackPill key={i} reference={packRef} />;
    const pluginChipRef = parsePluginChipMarker(part);
    if (pluginChipRef) return <PluginChipPill key={i} reference={pluginChipRef} />;
    const fileMarker = parseFileMarker(part);
    if (fileMarker) {
      const { name: fileName, path: filePath, isDirectory } = fileMarker;
      const kind = resolveFileKind(fileName);
      if (!isDirectory && kind === "image") {
        return <ImageFilePill key={i} fileName={fileName} filePath={filePath} />;
      }
      if (!isDirectory && filePath && isInlineVideoPath(fileName)) {
        return (
          <VideoFileChip
            key={i}
            fileName={fileName}
            filePath={filePath}
            className={CHIP_BASE_CLASS}
            labelClassName={CHIP_LABEL_CLASS}
            style={coloredFileChipStyle(fileName)}
          />
        );
      }
      return <FileChip key={i} fileName={fileName} filePath={filePath} isDirectory={isDirectory} />;
    }
    return <span key={i}>{part}</span>;
  });
}
