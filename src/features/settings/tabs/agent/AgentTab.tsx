import { AgentBehaviorSection } from "./AgentBehaviorSection";
import { DispatchRulesSection } from "./DispatchRulesSection";
import { FileScopeRows, FileScopeWarning } from "./FileScopeSection";
import { SandboxNetworkSection } from "./SandboxNetworkSection";
import { SandboxStatusSection } from "./SandboxStatusSection";
import { SubagentSandboxSection } from "../../../subagent-branches/SubagentSandboxSection";
import { WebResearchSection } from "./WebResearchSection";
import { SettingsPageNote } from "../../ui/SettingsPageLink";
import { SettingsStatusLine, SettingsTabLayout } from "../../ui/SettingsRows";
import { useTransientMessage } from "../../ui/useTransientMessage";

/**
 * 「模型与 Agent」组里 Agent 自己的几页，以及挪到「高级与诊断」的 Skill 脚本沙箱联网（Windows）和沙箱状态（Linux）。
 *
 * 原「Agent」一页装了运行门禁、联网、文件范围、子代理沙箱和 Windows 沙盒联网；现在按
 * 设计稿拆开：安全（确认 + 文件范围）、联网、运行方式、子代理工作区各一页。各 section 自己
 * 持有状态，这里只做装配与错误汇聚。
 *
 * 「子代理工作区」和「Skill 脚本沙箱联网」都带「沙箱」，却管的是两回事（前者是子代理的隔离工作目录，
 * 后者是 Windows 上 Skill 脚本的联网沙箱）：「子代理工作区」页顶放一行指路到联网那页；反向那条
 * 12-01 按「同一句话只说一次」删了。
 */

/**
 * 模型与 Agent › 安全：执行前确认、确认卡等待时长（秒数与逐类一直等同在一行）、文件访问范围、
 * 终端日志、别人派来的任务能否运行命令。卡片上「在设置里调整」的链接落到这一页。
 * 前四行同在一张列表里；全局档提示跟在列表下。
 */
export function AgentSafetyPage() {
  const { message, tone, show } = useTransientMessage();
  return (
    <SettingsTabLayout>
      <AgentBehaviorSection
        part="safety"
        onError={show}
        safetyRows={<FileScopeRows onError={show} />}
      />
      <FileScopeWarning />
      <DispatchRulesSection />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

/** 模型与 Agent › 联网：联网调研与默认搜索引擎。 */
export function AgentWebPage() {
  const { message, tone, show } = useTransientMessage();
  return (
    <SettingsTabLayout>
      <WebResearchSection onError={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

/** 模型与 Agent › 运行方式：编排、Todo、迭代上限、子代理并发。 */
export function AgentRuntimePage() {
  const { message, tone, show } = useTransientMessage();
  return (
    <SettingsTabLayout>
      <AgentBehaviorSection part="runtime" onError={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

/** 模型与 Agent › 子代理工作区（0.4.6 前叫「子代理沙箱」）。 */
export function AgentSandboxPage() {
  const { message, tone, show } = useTransientMessage();
  return (
    <SettingsTabLayout>
      <SettingsPageNote
        i18nKey="agent.subagentSandbox.networkNote"
        page="advanced.sandboxNetwork"
        tone="info"
      />
      <SubagentSandboxSection onError={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

/** 高级与诊断 › Skill 脚本沙箱联网（0.4.6 前叫「Windows 沙盒联网」）。 */
export function SandboxNetworkPage() {
  const { message, tone, show } = useTransientMessage();
  return (
    <SettingsTabLayout>
      <SandboxNetworkSection onError={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

/** 高级与诊断 › 沙箱状态：只有 Linux 有这一页（`hostPages.ts`）。 */
export function SandboxStatusPage() {
  return (
    <SettingsTabLayout>
      <SandboxStatusSection />
    </SettingsTabLayout>
  );
}
