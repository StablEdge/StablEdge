/**
 * 原「接入」tab（更早叫「远端控制」，UI-C 接入 v3）按设计稿拆到「连接与账号」组的几页，
 * 外加「高级与诊断」里的最近研判：
 * - 代码托管账号：GitHub 等平台令牌的唯一入口；
 * - 远端控制：0.4.6 删掉了这一页（只有一行摘要），账号和会话在一级页「远端控制」改，总览里有入口；
 * - 派任务进来（团队页）：收进待办规则；
 * - 任务同步（团队页）：待办与 GitHub Issue 双向同步；
 * - 最近一次研判：放「高级与诊断 › 诊断」。
 */
import { IssueSyncSection } from "../../../issues/sync/IssueSyncSection";
import { SettingsTabLayout } from "../../ui/SettingsRows";
import { ForgeAccountSection } from "./ForgeAccountSection";
import { IssueIntakeSection } from "./IssueIntakeSection";

/** 连接与账号 › 代码托管账号。 */
export function ForgeAccountsPage() {
  return (
    <SettingsTabLayout>
      <ForgeAccountSection />
    </SettingsTabLayout>
  );
}

/** 连接与账号 › 派任务进来（团队页）。 */
export function IssueIntakePage() {
  return (
    <SettingsTabLayout>
      <IssueIntakeSection />
    </SettingsTabLayout>
  );
}

/** 连接与账号 › 任务同步（团队页）。 */
export function IssueSyncPage() {
  return (
    <SettingsTabLayout>
      <IssueSyncSection />
    </SettingsTabLayout>
  );
}
