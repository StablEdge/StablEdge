/**
 * credential 域（宿主权威凭据 broker）的命令 args / result 契约。
 *
 * 与 `uiFontCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 * `credential_session_refresh`（Q-91）：前端改密成功后让宿主强制 refresh 一次，
 * 以响应里的 `must_change_password` 重新判定标志。
 * `credential_device_trust_op`（Q-104）：login / change_password / logout 经宿主转发，受信设备凭证只在宿主。
 * `credential_invite_op`（支5c）：登录页没有企业时用邀请码查邀请 / 加入。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface CredentialCommandContracts {
  credential_session_install: {
    args: { payload: P<"credentialSessionInstall">[0] };
    result: R<"credentialSessionInstall">;
  };
  credential_session_revoke: {
    args: {
      reason?: P<"credentialSessionRevoke">[0];
      notifyServer?: P<"credentialSessionRevoke">[1];
    };
    result: R<"credentialSessionRevoke">;
  };
  credential_company_switch: {
    args: {
      companyUserUuid: P<"credentialCompanySwitch">[0];
      companyUuid?: P<"credentialCompanySwitch">[1];
    };
    result: R<"credentialCompanySwitch">;
  };
  credential_session_get: { result: R<"credentialSessionGet"> };
  credential_session_refresh: { result: R<"credentialSessionRefresh"> };
  credential_token_ensure: {
    args: {
      minimumTtlSeconds?: P<"credentialTokenEnsure">[0];
      userFirst?: P<"credentialTokenEnsure">[1];
    };
    result: R<"credentialTokenEnsure">;
  };
  credential_device_trust_op: {
    args: { request: P<"credentialDeviceTrustOp">[0] };
    result: R<"credentialDeviceTrustOp">;
  };
  credential_invite_op: {
    args: { request: P<"credentialInviteOp">[0] };
    result: R<"credentialInviteOp">;
  };
}
