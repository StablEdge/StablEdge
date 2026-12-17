import { SettingsTabLayout } from "../../ui/SettingsRows";
import { SshProfileSection } from "./SshProfileSection";

/**
 * 「连接与账号 › SSH 服务器」：SSH profile（凭据、指纹 TOFU、连通性测试）。
 *
 * 消费方是远程工作区与远程终端。外部任务准入、代码托管账号与任务同步是「连接与账号」下的
 * 其他页；旧深链 key `remote` 仍解析到这里。
 */
export function RemoteTab() {
  return (
    <SettingsTabLayout>
      <SshProfileSection />
    </SettingsTabLayout>
  );
}
