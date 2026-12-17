import { MemorySection } from "./MemorySection";
import { ProjectRulesSection } from "./ProjectRulesSection";
import { PromptOverrideSection } from "./PromptOverrideSection";
import { SettingsStatusLine, SettingsTabLayout } from "../../ui/SettingsRows";
import { useTransientMessage } from "../../ui/useTransientMessage";

/**
 * 记忆与提示词：agent 读取的长期记忆（`user.db`）、系统提示词补充（账号配置
 * `prompt_overrides`）与项目规则文件（`AGENTS.md`），各占一个二级页。
 */
export function MemoryPage() {
  const { message, tone, show } = useTransientMessage();
  return (
    <SettingsTabLayout>
      <MemorySection onError={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

export function PromptOverridePage() {
  const { message, tone, show } = useTransientMessage();
  return (
    <SettingsTabLayout>
      <PromptOverrideSection onError={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

export function ProjectRulesPage() {
  const { message, tone, show } = useTransientMessage();
  return (
    <SettingsTabLayout>
      <ProjectRulesSection onError={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}
