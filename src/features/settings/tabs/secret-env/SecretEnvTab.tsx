import { SecretEnvSection } from "./SecretEnvSection";
import { SecretEnvRemoteHostsSection } from "./SecretEnvRemoteHostsSection";
import { SettingsStatusLine, SettingsTabLayout } from "../../ui/SettingsRows";
import { useTransientMessage } from "../../ui/useTransientMessage";

/** 密钥环境变量：值存系统钥匙串，agent 执行本地或 SSH 远端命令时按名字注入。 */
export function SecretEnvTab() {
  const { message, tone, show } = useTransientMessage();

  return (
    <SettingsTabLayout>
      <SecretEnvSection onError={show} />
      <SecretEnvRemoteHostsSection onError={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}
