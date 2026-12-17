/**
 * `plugin_worker` 工具卡：通用的可展开卡片，结果是宿主改写过的暂停 `control` 时在下方挂
 * 「继续」卡片。不知道所在对话（`threadId` 为空，如成员过程视图）时不挂。
 */
import type { ReactNode } from "react";
import {
  ExpandableToolCallCard,
  type ToolCallStatus,
} from "../../components/Chat/chatCards/ToolCallCards";
import { parsePausedControl } from "./pausedControl";
import { PluginResumeCard } from "./PluginResumeCard";

export function PluginWorkerToolCard({
  icon,
  label,
  toolName,
  input,
  output,
  status,
  threadId,
}: {
  icon: ReactNode;
  label: string;
  toolName: string;
  input: string;
  output?: string;
  status: ToolCallStatus;
  threadId?: string | null;
}) {
  const paused = threadId ? parsePausedControl(toolName, output) : null;
  return (
    <div>
      <ExpandableToolCallCard
        icon={icon}
        label={label}
        resultTool={toolName}
        input={input}
        output={output}
        status={status}
      />
      {paused && threadId ? <PluginResumeCard control={paused} threadId={threadId} /> : null}
    </div>
  );
}
