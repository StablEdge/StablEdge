import type { ChatErrorNotice } from "../../../stores/chatState";
import { resolveThreadModelKey, useModelStore } from "../../../stores/modelStore";
import {
  buildErrorReport,
  completeErrorReport,
  formatErrorReportText,
  type ErrorReport,
} from "./errorReport";
import { loadErrorReportAppContext } from "./errorReportContext";

/**
 * 错误条最终对外的结构化报告：工厂建条时冻结的报告补上应用版本 / 平台。
 * 「复制详情」、下载文件与上报宿主都走这里，所以三者逐字段一致。
 * 没有冻结报告的旧错误条按当前上下文现场拼。
 */
export async function resolveNoticeReport(
  notice: ChatErrorNotice,
  threadId: string | null,
): Promise<ErrorReport> {
  const app = await loadErrorReportAppContext();
  if (notice.report) return completeErrorReport(notice.report, app);
  return buildErrorReport(notice, {
    threadId,
    modelKey: resolveThreadModelKey(useModelStore.getState(), threadId),
    ...app,
  });
}

export async function resolveNoticeReportText(
  notice: ChatErrorNotice,
  threadId: string | null,
): Promise<string> {
  return formatErrorReportText(await resolveNoticeReport(notice, threadId));
}
