/**
 * issues 域「外部任务准入（待接入）」命令的 args / result 契约（41-3）。
 *
 * 与 `issueCommands.ts` 同样经 `interface CommandContracts extends ...` 合并；命令名常量在
 * `commands.ts` 的 `CMD`。写命令都带账号作用域令牌。凭据只进不出：保存只回成功，
 * 校验只回成功与否和缺的权限。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { AccountScopeToken, CommandSignatures as G, IntakeItem } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface IssueIntakeCommandContracts {
  // ---- 只读 ----
  /** 待接入列表 + 模式 + 最近一次轮询（本机未运行时不接单）。 */
  issue_intake_list: {
    args: { pendingOnly: P<"issueIntakeList">[0] };
    result: R<"issueIntakeList">;
  };
  /** 一条回复来源的全部回执（只追加，永久保留）。 */
  issue_intake_receipts: {
    args: { effectId: P<"issueIntakeReceipts">[0] };
    result: R<"issueIntakeReceipts">;
  };
  issue_intake_settings_get: { result: R<"issueIntakeSettingsGet"> };

  // ---- 本人写操作 ----
  issue_intake_accept: {
    args: {
      id: P<"issueIntakeAccept">[0];
      input: P<"issueIntakeAccept">[1];
      scopeToken: P<"issueIntakeAccept">[2];
    };
    result: R<"issueIntakeAccept">;
  };
  issue_intake_reject: {
    args: {
      id: P<"issueIntakeReject">[0];
      reason: P<"issueIntakeReject">[1];
      scopeToken: P<"issueIntakeReject">[2];
    };
    result: R<"issueIntakeReject">;
  };
  issue_intake_reply_retry: {
    args: {
      effectId: P<"issueIntakeReplyRetry">[0];
      scopeToken: P<"issueIntakeReplyRetry">[1];
    };
    result: R<"issueIntakeReplyRetry">;
  };
  /** 研判失败后本人点「重新研判」：只对待处理且研判失败的记录生效。 */
  issue_intake_judge_retry: {
    args: {
      id: P<"issueIntakeJudgeRetry">[0];
      scopeToken: P<"issueIntakeJudgeRetry">[1];
    };
    result: R<"issueIntakeJudgeRetry">;
  };
  /**
   * Q332 详情页「提醒此人 / 不再提醒」：只传待接入 id，发起人的数字 id 由宿主从记录里取。
   * 宿主源头已加命令，`src/generated/commands.ts` 要等维护者跑 codegen 才有签名，这里先手写形状；
   * codegen 之后可换成 `P<"issueIntakeNotifyWatchSet">` / `R<...>`。
   */
  issue_intake_notify_watch_set: {
    args: { intakeId: string; watch: boolean; scopeToken: AccountScopeToken };
    result: IntakeItem;
  };
  issue_intake_settings_save: {
    args: {
      settings: P<"issueIntakeSettingsSave">[0];
      scopeToken: P<"issueIntakeSettingsSave">[1];
    };
    result: R<"issueIntakeSettingsSave">;
  };
  issue_intake_poll_now: { result: R<"issueIntakePollNow"> };
  /** 校验来源连接：只回成功与否、缺的权限与本人身份，不回显凭据。 */
  issue_intake_check: {
    args: { source: P<"issueIntakeCheck">[0]; scopeToken: P<"issueIntakeCheck">[1] };
    result: R<"issueIntakeCheck">;
  };
}
