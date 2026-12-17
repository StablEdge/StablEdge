/**
 * 能力页 › CLI 的命令 args / result 契约。
 *
 * 与 `mcpCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 * 六个写命令末尾带账号作用域令牌，两个读命令不带（见 W4a 契约 §1）。
 * 推荐目录（0.4.7 P2，`cli_catalog_*`）：安装与登录带令牌，列表 / 计划 / 状态不带。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface CliCommandContracts {
  // ---- 读 ----
  cli_list: { result: R<"cliList"> };
  cli_list_available: { result: R<"cliListAvailable"> };

  // ---- 写（返回最新全量列表，并广播 cli_catalog_changed） ----
  cli_scan: {
    args: { scopeToken: P<"cliScan">[0] };
    result: R<"cliScan">;
  };
  cli_add: {
    args: { input: P<"cliAdd">[0]; scopeToken: P<"cliAdd">[1] };
    result: R<"cliAdd">;
  };
  cli_update: {
    args: {
      name: P<"cliUpdate">[0];
      input: P<"cliUpdate">[1];
      scopeToken: P<"cliUpdate">[2];
    };
    result: R<"cliUpdate">;
  };
  cli_set_enabled: {
    args: {
      name: P<"cliSetEnabled">[0];
      enabled: P<"cliSetEnabled">[1];
      scopeToken: P<"cliSetEnabled">[2];
    };
    result: R<"cliSetEnabled">;
  };
  cli_remove: {
    args: { name: P<"cliRemove">[0]; scopeToken: P<"cliRemove">[1] };
    result: R<"cliRemove">;
  };
  cli_redetect: {
    args: { name: P<"cliRedetect">[0]; scopeToken: P<"cliRedetect">[1] };
    result: R<"cliRedetect">;
  };

  // ---- 推荐目录：官方 CLI 一键安装、登录与登录状态（状态变化广播 cli_auth_changed） ----
  cli_catalog_list: { result: R<"cliCatalogList"> };
  cli_catalog_plan: {
    args: { catalogId: P<"cliCatalogPlan">[0] };
    result: R<"cliCatalogPlan">;
  };
  cli_catalog_install: {
    args: {
      catalogId: P<"cliCatalogInstall">[0];
      scopeToken: P<"cliCatalogInstall">[1];
    };
    result: R<"cliCatalogInstall">;
  };
  cli_catalog_status: {
    args: { catalogId: P<"cliCatalogStatus">[0] };
    result: R<"cliCatalogStatus">;
  };
  cli_catalog_login: {
    args: {
      catalogId: P<"cliCatalogLogin">[0];
      step: P<"cliCatalogLogin">[1];
      scopeToken: P<"cliCatalogLogin">[2];
    };
    result: R<"cliCatalogLogin">;
  };
}
