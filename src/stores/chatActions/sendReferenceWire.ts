/**
 * 请求体里用户随这条消息附带的引用：代码选区（`code_references`）、Office 选区
 * （`office_references`）和插件包裹的说明与引用值（`plugin_chips`）。只换成线上字段名，
 * 没有时都是 undefined（三个键始终在，与原先直接写在请求体里的形状一致）。
 */
import type { AgentStreamRequest } from "../../api/agent/startAgentStream";
import type { SendMessageOptions } from "../../entities/chat/types";
import { pluginChipNotesForSend } from "../../features/chat/plugin-chip/pluginChipNotes";

export type ReferenceWire = Pick<
  AgentStreamRequest,
  "code_references" | "office_references" | "plugin_chips"
>;

export function referenceWire(
  message: Pick<
    SendMessageOptions,
    "codeReferences" | "officeReferences" | "pluginChips" | "compactOnly"
  >,
): ReferenceWire {
  const { codeReferences, officeReferences, pluginChips, compactOnly = false } = message;
  return {
    code_references: codeReferences?.length
      ? codeReferences.map((r) => ({
          path: r.path,
          name: r.fileName,
          start_line: r.startLine,
          end_line: r.endLine,
          text: r.text,
          language_id: r.languageId,
          truncated: r.truncated,
        }))
      : undefined,
    office_references: officeReferences?.length
      ? officeReferences.map((r) => ({
          kind: r.kind,
          path: r.path,
          name: r.fileName,
          label: r.label,
          locator: r.locator,
          text: r.text,
          truncated: r.truncated,
        }))
      : undefined,
    // 插件包裹只带有正文或 ref 的；主动压缩轮不调主模型，不带。
    plugin_chips: compactOnly ? undefined : pluginChipNotesForSend(pluginChips),
  };
}
