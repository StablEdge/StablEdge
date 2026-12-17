/**
 * auth 域（P1-5 Phase 1 + P2-4 session）与 `app_relaunch` 的命令 args / result 契约。
 *
 * 与 `credentialCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 * 入参 / 返回均由 `CommandSignatures` 推导。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult, GeneratedCommandSuccess } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;
type S<K extends keyof G> = GeneratedCommandSuccess<G[K]>;

export interface AuthCommandContracts {
  auth_get_device_id: { result: S<"authGetDeviceId"> };
  auth_get_active_identity: { result: S<"authGetActiveIdentity"> };
  auth_get_scope_token: { result: S<"authGetScopeToken"> };
  auth_get_gateway_port: { result: S<"authGetGatewayPort"> };

  // ---- auth session（P2-4 凭据迁出 localStorage） ----
  auth_save_session: {
    args: { session: P<"authSaveSession">[0] };
    result: R<"authSaveSession">;
  };
  auth_load_session: { result: S<"authLoadSession"> };
  auth_clear_session: { result: R<"authClearSession"> };
  auth_set_active_identity: {
    args: {
      backendUserId: P<"authSetActiveIdentity">[0];
      tenantId: P<"authSetActiveIdentity">[1];
      legacyBackendUserId: P<"authSetActiveIdentity">[2];
      username: P<"authSetActiveIdentity">[3];
      authIssuer: P<"authSetActiveIdentity">[4];
      principalKind: P<"authSetActiveIdentity">[5];
    };
    result: S<"authSetActiveIdentity">;
  };
  auth_apply_active_identity: { result: S<"authApplyActiveIdentity"> };
  auth_clear_active_identity: { result: S<"authClearActiveIdentity"> };

  app_relaunch: { result: R<"appRelaunch"> };
}
