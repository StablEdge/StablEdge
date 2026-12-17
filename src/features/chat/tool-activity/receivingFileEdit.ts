import {
  FILE_CREATE_TOOL,
  FILE_MODIFY_TOOL,
  parseFileEdit,
  TEXT_FILE_TOOL,
} from "../../../stores/streamHandlers/toolFileEdits";
import { toolAction } from "../../../components/Chat/chatCards/toolCallLabels";
import { extractJsonString } from "../../../components/Chat/chatCards/ToolCallCards";

export interface ReceivingToolCall {
  toolName: string;
  input: string;
  output?: string;
  failed?: boolean;
  /** 流结束收尾时打的取消标记：参数不会再来了，不是「还在接收」。 */
  cancelled?: boolean;
}

/**
 * 写文件工具的参数还在流式接收（JSON 尚不完整）时返回动作和已收到的路径；参数收齐、
 * 已有结果、失败或已被中断时返回 null，交给文件卡片展示改动 / 中断态。
 */
export function receivingFileEdit(
  call: ReceivingToolCall,
): { action: "create" | "modify"; path: string } | null {
  if (call.output || call.failed || call.cancelled) return null;
  const action =
    call.toolName === FILE_CREATE_TOOL
      ? "create"
      : call.toolName === FILE_MODIFY_TOOL
        ? "modify"
        : call.toolName === TEXT_FILE_TOOL
          ? toolAction(call.input)
          : "";
  if (action !== "create" && action !== "modify") return null;
  if (parseFileEdit(call.toolName, call.input)) return null;
  const path =
    extractJsonString(call.input, "path") ||
    extractJsonString(call.input, "file_path") ||
    extractJsonString(call.input, "file");
  return { action, path };
}
