/**
 * 手机填写密钥类卡片（docs/手机随行配对方案.md §6.22）的命令 args / result 契约。
 *
 * 与 `credentialCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 * 三条命令都不收、不回任何值：值只从手机经 `secret.submit` 进宿主。
 * 同事卡（转发 / 派待办）在手机上确认的三条命令（同事三线接口 §6）是同一套登记 / 抢锁 / 了结，也放在这里。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface MobileSecretCommandContracts {
  mobile_secret_arm: {
    args: { card: P<"mobileSecretArm">[0]; scopeToken: P<"mobileSecretArm">[1] };
    result: R<"mobileSecretArm">;
  };
  mobile_secret_claim: {
    args: { needId: P<"mobileSecretClaim">[0] };
    result: R<"mobileSecretClaim">;
  };
  mobile_secret_settle: {
    args: { needId: P<"mobileSecretSettle">[0]; reason: P<"mobileSecretSettle">[1] };
    result: R<"mobileSecretSettle">;
  };
  mobile_colleague_arm: {
    args: { card: P<"mobileColleagueArm">[0]; scopeToken: P<"mobileColleagueArm">[1] };
    result: R<"mobileColleagueArm">;
  };
  mobile_colleague_claim: {
    args: { needId: P<"mobileColleagueClaim">[0] };
    result: R<"mobileColleagueClaim">;
  };
  mobile_colleague_settle: {
    args: { needId: P<"mobileColleagueSettle">[0]; reason: P<"mobileColleagueSettle">[1] };
    result: R<"mobileColleagueSettle">;
  };
}
