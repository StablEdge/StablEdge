import { useTranslation } from "react-i18next";
import { getToolDisplay } from "./toolDisplay";
import { FileToolCallCard } from "./FileToolCallCard";
import { ImageToolCallCard } from "./ImageToolCallCard";
import { BrowserTrail } from "./BrowserTrail";
import { WebResearchGroup } from "./WebResearchCards";
import { TerminalKillCompact, TerminalToolCard, TerminalWaitCompact } from "./TerminalToolCall";
import {
  creativeImageCardInfo,
  extractToolImagePaths,
  imageFileName,
  isImageAnalysisToolCall,
  isImageToolCall,
  TOOL_NAME_VIEW_IMAGE,
} from "./toolImages";
import {
  CollapsibleToolCallGroup,
  CompactToolCallCard,
  ExpandableToolCallCard,
  parseActionName,
} from "./ToolCallCards";
import {
  buildSkillScriptDetail,
  getPluginToolLabel,
  getSkillToolSummary,
  getToolStatus,
  isCompactTool,
  isSkillScript,
  isWebResearchTool,
  NON_AUTHORING_SKILL_TOOLS,
  TERMINAL_TOOLS,
  toolAction,
} from "./toolCallLabels";
import { LEGACY_REMOTE_TOOL_LABELS } from "./legacyToolLabels";
import { useToolLabel } from "../../../entities/tool-label";
import { isFileEditTool } from "../../../stores/streamHandlers/toolFileEdits";
import { receivingFileEdit } from "../../../features/chat/tool-activity/receivingFileEdit";
import { baseName } from "../../Layout/projectFiles/fileActions";
import { ShimmerStatusLine } from "./ShimmerStatusLine";
import { SleepStatusLine } from "./SleepStatusLine";
import { isSleepLineCall } from "../../../features/background-subagents/sleepLineState";
import { CompactToolGroup } from "../../../features/chat/compact-tools/CompactToolGroup";
import { compactGroupKey } from "../../../features/chat/compact-tools/exploreGroup";
import { PeerToolCard } from "../../../features/peer-inbox/PeerToolCard";
import * as memoryCard from "../../../features/chat/memory-card";
import * as mcpChat from "../../../features/abilities/mcp/chat";
import { isPeerToolCall } from "../../../features/peer-inbox/peerToolLabel";
import { TOOL_NAME_BROWSER, TOOL_NAME_TODO_WRITE } from "../constants";
import type { RenderTurn } from "../../../entities/chat/types";
import { toolCancelledHint } from "../../../features/chat/tool-output/cancelledHints";
import { PluginWorkerToolCard } from "../../../features/plugin-control/PluginWorkerToolCard";
import { ToolCardBoundaries } from "../MessageItemBoundary";

type RenderToolCall = RenderTurn["toolCalls"][number];

type ToolCallBlockProps = {
  calls: RenderToolCall[];
  /** 所在轮次已结束（不再流式）：没有结果的调用显示「已中断」。不知道轮次状态时不传。 */
  turnEnded?: boolean;
  /** 所在对话；给了才在插件暂停结果下挂「继续」卡片。 */
  threadId?: string | null;
};

export function ToolCallBlock({ calls, turnEnded = false, threadId }: ToolCallBlockProps) {
  const { t } = useTranslation("chat");
  const toolName = useToolLabel();
  const statusOf = (item: RenderToolCall) =>
    getToolStatus(item.output, item.failed, turnEnded, item.executed);
  // todo_write 不做显性工具卡展示：任务进度由独立的"任务进度"卡片承载。
  const visibleCalls = (calls || []).filter((c) => c.toolName !== TOOL_NAME_TODO_WRITE);
  if (visibleCalls.length === 0) return null;

  const cards = [];
  for (let i = 0; i < visibleCalls.length; i += 1) {
    const call = visibleCalls[i];
    const receivingEdit = !turnEnded && receivingFileEdit(call);
    if (receivingEdit) {
      cards.push(
        <ShimmerStatusLine
          key={`${call.toolCallId}-${i}`}
          verb={t(receivingEdit.action === "create" ? "status.creatingFile" : "status.editingFile")}
          name={receivingEdit.path ? baseName(receivingEdit.path) : undefined}
        />,
      );
      continue;
    }
    if (isFileEditTool(call.toolName, call.input)) {
      cards.push(
        <FileToolCallCard key={`${call.toolCallId}-${i}`} {...call} turnEnded={turnEnded} />,
      );
      continue;
    }
    if (isSleepLineCall(call, turnEnded)) {
      cards.push(<SleepStatusLine key={call.toolCallId} {...call} {...{ turnEnded, threadId }} />);
      continue;
    }

    if (call.toolName === TOOL_NAME_BROWSER) {
      const group = [call];
      while (i + 1 < visibleCalls.length && visibleCalls[i + 1].toolName === TOOL_NAME_BROWSER) {
        group.push(visibleCalls[i + 1]);
        i += 1;
      }
      cards.push(
        <BrowserTrail
          key={`${call.toolCallId}-${cards.length}`}
          steps={group.map((item) => ({
            toolCallId: item.toolCallId,
            input: item.input,
            output: item.output,
            status: statusOf(item),
          }))}
        />,
      );
      continue;
    }

    if (isImageToolCall(call.toolName, call.input)) {
      const status = statusOf(call);
      const paths = extractToolImagePaths(call.toolName, call.input, call.output);
      const isAnalysis = isImageAnalysisToolCall(call.toolName);
      const defaultLabel =
        call.toolName === TOOL_NAME_VIEW_IMAGE && paths.length === 1
          ? imageFileName(paths[0])
          : toolName(call.toolName, toolAction(call.input)) || t("tool.genericAction");
      const shownCount = isAnalysis ? Math.min(paths.length, 1) : paths.length;
      cards.push(
        <ImageToolCallCard
          key={`${call.toolCallId}-${i}`}
          label={parseActionName(call.input) || defaultLabel}
          detail={shownCount > 1 ? t("tool.imageCount", { count: shownCount }) : undefined}
          paths={paths}
          output={call.output}
          status={status}
          analysisText={isAnalysis ? (call.output ?? "") : undefined}
          creative={creativeImageCardInfo(call.toolName, call.input)}
        />,
      );
      continue;
    }

    if (isWebResearchTool(call.toolName)) {
      const group = [call];
      while (i + 1 < visibleCalls.length && visibleCalls[i + 1].toolName === call.toolName) {
        group.push(visibleCalls[i + 1]);
        i += 1;
      }
      cards.push(
        <WebResearchGroup
          key={`${call.toolName}-${call.toolCallId}-${cards.length}`}
          group={group}
          groupTitle={t("tool.webResearchGroup")}
          toolLabel={(name) => toolName(name)}
          turnEnded={turnEnded}
        />,
      );
      continue;
    }

    if (isCompactTool(call.toolName, call.input)) {
      // 读文件与搜索文件共用一个分组键：交替出现也合进同一个「勘阅」组。
      const groupKey = compactGroupKey(call.toolName, call.input);
      const group = [call];
      while (
        i + 1 < visibleCalls.length &&
        isCompactTool(visibleCalls[i + 1].toolName, visibleCalls[i + 1].input) &&
        compactGroupKey(visibleCalls[i + 1].toolName, visibleCalls[i + 1].input) === groupKey &&
        !isFileEditTool(visibleCalls[i + 1].toolName, visibleCalls[i + 1].input)
      ) {
        group.push(visibleCalls[i + 1]);
        i += 1;
      }
      cards.push(
        <CompactToolGroup
          key={`compact-${call.toolCallId}`}
          group={group}
          groupKey={groupKey}
          turnEnded={turnEnded}
        />,
      );
      continue;
    }

    const status = statusOf(call);
    const { icon } = getToolDisplay(call.toolName);
    if (TERMINAL_TOOLS.has(call.toolName)) {
      const key = `${call.toolCallId}-${i}`;
      const action = toolAction(call.input);
      const { input, output, shellOutcome, toolCallId } = call;
      if (action === "wait") {
        cards.push(
          <TerminalWaitCompact
            key={key}
            {...{ input, output, status, shellOutcome, toolCallId }}
          />,
        );
      } else if (action === "kill") {
        cards.push(<TerminalKillCompact key={key} {...{ input, output, status, shellOutcome }} />);
      } else {
        cards.push(
          <TerminalToolCard
            key={key}
            {...{ icon, input, output, status, shellOutcome, toolCallId }}
          />,
        );
      }
      continue;
    }
    if (mcpChat.isMcpToolName(call.toolName)) {
      cards.push(<mcpChat.McpToolCallCard key={call.toolCallId} {...call} {...{ icon, status }} />);
      continue;
    }
    const skillSummary = getSkillToolSummary(call.toolName, call.input, t);
    if (skillSummary) {
      if (!isSkillScript(call)) {
        const group = [call];
        while (
          i + 1 < visibleCalls.length &&
          NON_AUTHORING_SKILL_TOOLS.has(visibleCalls[i + 1].toolName) &&
          !isSkillScript(visibleCalls[i + 1])
        ) {
          group.push(visibleCalls[i + 1]);
          i += 1;
        }
        if (group.length > 1) {
          cards.push(
            <CollapsibleToolCallGroup
              key={`skill-${call.toolCallId}-${cards.length}`}
              title={skillSummary.label}
              icon={getToolDisplay("skill").icon}
            >
              {group.map((item) => (
                <CompactToolCallCard
                  key={item.toolCallId}
                  icon={getToolDisplay(item.toolName).icon}
                  detail={getSkillToolSummary(item.toolName, item.input, t)?.detail}
                  status={statusOf(item)}
                />
              ))}
            </CollapsibleToolCallGroup>,
          );
          continue;
        }
      }
      if (isSkillScript(call)) {
        cards.push(
          <ExpandableToolCallCard
            key={`${call.toolCallId}-${i}`}
            icon={icon}
            label={`${skillSummary.label} · ${skillSummary.detail}`}
            resultTool={call.toolName}
            input={call.input}
            inputDetail={buildSkillScriptDetail(call.input)}
            output={call.output}
            status={status}
          />,
        );
        continue;
      }
      cards.push(
        <CompactToolCallCard
          key={`${call.toolCallId}-${i}`}
          icon={icon}
          label={skillSummary.label}
          detail={skillSummary.detail}
          status={status}
        />,
      );
      continue;
    }
    if (isPeerToolCall(call.toolName, call.input)) {
      const peerProps = { icon, input: call.input, output: call.output, status };
      cards.push(<PeerToolCard key={`${call.toolCallId}-${i}`} {...peerProps} />);
      continue;
    }
    if (memoryCard.memoryWriteAction(call.toolName, call.input)) {
      const memoryProps = { icon, toolName: call.toolName, input: call.input, output: call.output };
      cards.push(
        <memoryCard.MemoryWriteCard
          key={`${call.toolCallId}-${i}`}
          {...memoryProps}
          status={status}
        />,
      );
      continue;
    }
    const pluginLabel = getPluginToolLabel(call.toolName, call.input, t);
    if (pluginLabel) {
      const pluginProps = { icon, label: pluginLabel, toolName: call.toolName, status, threadId };
      cards.push(
        <PluginWorkerToolCard
          key={`${call.toolCallId}-${i}`}
          {...pluginProps}
          input={call.input}
          output={call.output}
        />,
      );
      continue;
    }
    // 可见性只服从 SSE `hidden` 契约；未知的公开工具也必须有容器，但用脱敏通用标题，
    // 绝不把内部工具名直接摊给用户。
    const label =
      parseActionName(call.input) ||
      toolName(call.toolName, toolAction(call.input)) ||
      LEGACY_REMOTE_TOOL_LABELS[call.toolName]?.(t) ||
      t("tool.genericAction");
    cards.push(
      <ExpandableToolCallCard
        key={`${call.toolCallId}-${i}`}
        icon={icon}
        label={label}
        toolName={call.toolName}
        input={call.input}
        output={toolCancelledHint(call, t) ?? call.output}
        status={status}
      />,
    );
  }

  return <ToolCardBoundaries cards={cards} resetKey={calls} />;
}
