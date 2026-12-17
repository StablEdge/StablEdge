import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useToolLabel } from "../../../entities/tool-label";
import {
  ExpandableToolCallCard,
  type ToolCallStatus,
} from "../../../components/Chat/chatCards/ToolCallCards";
import { TOOL_STATUS_SUCCESS } from "../../../components/Chat/constants";
import { MEMORY_CARD_NAME_KEY, MEMORY_DONE_VERB_KEYS, MEMORY_TOOL } from "./constants";
import { MemoryTierTag } from "./MemoryTierTag";
import {
  memoryDisplayName,
  memoryWriteAction,
  memoryWrittenText,
  resolveMemoryTier,
} from "./memoryTier";

export interface MemoryWriteCardProps {
  icon: ReactNode;
  toolName: string;
  input: string;
  output?: string;
  status: ToolCallStatus;
}

/**
 * 记忆写入卡（保存 / 更新 / 删除）：标题是「操作 + 档位徽标 + 记忆名」，如「已保存 [项目 · 深刻记忆]「标题」」。
 * 认不出档位的旧消息退回原来的通用标题，不报错。
 */
export function MemoryWriteCard({ icon, toolName, input, output, status }: MemoryWriteCardProps) {
  const { t } = useTranslation("chat");
  const toolLabel = useToolLabel();
  const action = memoryWriteAction(toolName, input);
  const tier = resolveMemoryTier(input, output);
  const done = status === TOOL_STATUS_SUCCESS && tier !== null && action !== null;
  const name = done ? memoryDisplayName(input, output) : "";
  const label = done
    ? t(MEMORY_DONE_VERB_KEYS[action])
    : toolLabel(toolName, action ?? "") || toolLabel(MEMORY_TOOL, "");
  return (
    <ExpandableToolCallCard
      icon={icon}
      label={label}
      badge={tier ? <MemoryTierTag tier={tier} /> : undefined}
      detail={name ? t(MEMORY_CARD_NAME_KEY, { name }) : undefined}
      resultTool={toolName}
      input={input}
      inputDetail={memoryWrittenText(input) || undefined}
      output={output}
      status={status}
    />
  );
}
