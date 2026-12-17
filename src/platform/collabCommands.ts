/**
 * @同事转发（`colleague_share_*`，collab 域）的命令 args / result 契约。
 *
 * 与 `syncCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface CommandContracts
 * extends` 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface CollabCommandContracts {
  colleague_share_create: {
    args: { request: P<"colleagueShareCreate">[0]; scopeToken: P<"colleagueShareCreate">[1] };
    result: R<"colleagueShareCreate">;
  };
  colleague_share_list: {
    args: { request: P<"colleagueShareList">[0] };
    result: R<"colleagueShareList">;
  };
  colleague_share_get: {
    args: { shareUuid: P<"colleagueShareGet">[0] };
    result: R<"colleagueShareGet">;
  };
  colleague_share_reply: {
    args: { request: P<"colleagueShareReply">[0]; scopeToken: P<"colleagueShareReply">[1] };
    result: R<"colleagueShareReply">;
  };
  colleague_share_mark: {
    args: {
      shareUuid: P<"colleagueShareMark">[0];
      op: P<"colleagueShareMark">[1];
      scopeToken: P<"colleagueShareMark">[2];
    };
    result: R<"colleagueShareMark">;
  };
  colleague_share_agent_request_status: {
    args: {
      request: P<"colleagueShareAgentRequestStatus">[0];
      scopeToken: P<"colleagueShareAgentRequestStatus">[1];
    };
    result: R<"colleagueShareAgentRequestStatus">;
  };
  colleague_share_summary: {
    args: { request: P<"colleagueShareSummary">[0] };
    result: R<"colleagueShareSummary">;
  };
  colleague_share_intake_submit: {
    args: {
      request: P<"colleagueShareIntakeSubmit">[0];
      scopeToken: P<"colleagueShareIntakeSubmit">[1];
    };
    result: R<"colleagueShareIntakeSubmit">;
  };
}
