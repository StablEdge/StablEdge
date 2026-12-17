/**
 * 单节点日志页：从本轮运行轨迹里按节点过滤。
 *
 * 容器节点（iteration / loop）会连带展示子图日志——子图节点 id 带
 * `containerId/pass/` 前缀，按前缀匹配即可。
 */
import { useTranslation } from "react-i18next";
import { ExecutionLogList } from "../../../flow/components/ExecutionLogList";
import { useTaskRunTraceStore } from "../../observability/taskRunTraceStore";

export function NodeLogsTab({ nodeId }: { nodeId: string }) {
  const { t } = useTranslation("tasks");
  const logs = useTaskRunTraceStore((s) => s.logs);
  const scoped = logs.filter(
    (entry) => entry.nodeId === nodeId || entry.nodeId.startsWith(`${nodeId}/`),
  );

  return (
    <div className="text-caption">
      <ExecutionLogList logs={scoped} emptyLabel={t("panel.noLogs")} autoScroll={false} />
    </div>
  );
}
