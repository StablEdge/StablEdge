/**
 * 用户主题（`.sdt` 主题包）与登录页主题的命令 args / result 契约。
 *
 * 与 `uiFontCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 资源分块读取（`*_asset_read`）宿主走原始字节响应，前端拿到的是 `ArrayBuffer`；
 * 生成签名写的是 `number[]`，这里两种都接住，由 `features/theme/runtime/assetBytes.ts` 归一。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

/** 资源分块读的返回体：宿主原始字节（`ArrayBuffer`）或旧式数字数组。 */
export type ThemeAssetChunk = ArrayBuffer | Uint8Array | number[];

export interface UiThemeCommandContracts {
  ui_theme_inspect: {
    args: { packagePath: P<"uiThemeInspect">[0] };
    result: R<"uiThemeInspect">;
  };
  ui_theme_import: {
    args: {
      packagePath: P<"uiThemeImport">[0];
      requestId: P<"uiThemeImport">[1];
      replaceThemeId: P<"uiThemeImport">[2];
      scopeToken: P<"uiThemeImport">[3];
    };
    result: R<"uiThemeImport">;
  };
  ui_theme_import_cancel: {
    args: { requestId: P<"uiThemeImportCancel">[0] };
    result: R<"uiThemeImportCancel">;
  };
  ui_theme_list: { result: R<"uiThemeList"> };
  ui_theme_load: {
    args: { themeId: P<"uiThemeLoad">[0] };
    result: R<"uiThemeLoad">;
  };
  ui_theme_asset_read: {
    args: {
      themeId: P<"uiThemeAssetRead">[0];
      assetHash: P<"uiThemeAssetRead">[1];
      offset: P<"uiThemeAssetRead">[2];
      length: P<"uiThemeAssetRead">[3];
    };
    result: ThemeAssetChunk;
  };
  ui_theme_apply: {
    args: {
      themeId: P<"uiThemeApply">[0];
      applyLayout: P<"uiThemeApply">[1];
      layoutBackup: P<"uiThemeApply">[2];
      layoutRevision: P<"uiThemeApply">[3];
      scopeToken: P<"uiThemeApply">[4];
    };
    result: R<"uiThemeApply">;
  };
  ui_theme_revert: {
    args: { scopeToken: P<"uiThemeRevert">[0] };
    result: R<"uiThemeRevert">;
  };
  ui_theme_reset: {
    args: { scopeToken: P<"uiThemeReset">[0] };
    result: R<"uiThemeReset">;
  };
  ui_theme_export: {
    args: {
      themeId: P<"uiThemeExport">[0];
      outputPath: P<"uiThemeExport">[1];
      workspace: P<"uiThemeExport">[2];
      scopeToken: P<"uiThemeExport">[3];
    };
    result: R<"uiThemeExport">;
  };
  ui_theme_delete: {
    args: { themeId: P<"uiThemeDelete">[0]; scopeToken: P<"uiThemeDelete">[1] };
    result: R<"uiThemeDelete">;
  };
  ui_login_theme_get: { result: R<"uiLoginThemeGet"> };
  ui_login_theme_asset_read: {
    args: {
      assetHash: P<"uiLoginThemeAssetRead">[0];
      offset: P<"uiLoginThemeAssetRead">[1];
      length: P<"uiLoginThemeAssetRead">[2];
    };
    result: ThemeAssetChunk;
  };
  ui_login_theme_set: {
    args: { source: P<"uiLoginThemeSet">[0]; scopeToken: P<"uiLoginThemeSet">[1] };
    result: R<"uiLoginThemeSet">;
  };
  ui_login_theme_reset: { result: R<"uiLoginThemeReset"> };
  ui_login_theme_state: { result: R<"uiLoginThemeState"> };
  ui_theme_window_icon_apply: {
    args: { themeId: P<"uiThemeWindowIconApply">[0] };
    result: R<"uiThemeWindowIconApply">;
  };
  app_take_open_requests: {
    args: { kind: P<"appTakeOpenRequests">[0] };
    result: R<"appTakeOpenRequests">;
  };
}
