import { SettingsSection, SettingsTabLayout } from "../../ui/SettingsRows";
import { AccessDiagnosticsCopy } from "../access/AccessOverviewSection";
import { IntakeLastReportSection } from "../access/IntakeLastReportSection";
import { AgentBrowserSection } from "../browser/AgentBrowserSection";
import { ConversationExportSection } from "../files/ConversationExportSection";
import { LlmCaptureSection } from "../files/LlmCaptureSection";
import { LastExitSection } from "./LastExitSection";

/**
 * 高级与诊断 › 诊断：排查问题时才用到的项，集中自原「文件」「接入」「浏览器」三页。
 * 上次退出记录与打包本地日志、记录模型请求、导出对话数据（0.4.6 前在「数据与存储 › 导出与找回」）、
 * 复制远端控制诊断信息、最近一次研判「派任务进来」、Agent 浏览器的引擎与活动会话数。
 */
export function DiagnosticsPage() {
  return (
    <SettingsTabLayout>
      <LastExitSection />
      <LlmCaptureSection />
      <ConversationExportSection />
      <SettingsSection>
        <AccessDiagnosticsCopy />
      </SettingsSection>
      <IntakeLastReportSection />
      <AgentBrowserSection part="diagnostics" />
    </SettingsTabLayout>
  );
}
