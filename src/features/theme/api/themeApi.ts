/**
 * 主题命令的薄封装：补上账号作用域令牌，其余原样转交宿主。
 */
import type {
  JsonValue,
  LoginThemeSource,
  OpenRequest,
  ThemeActiveState,
  ThemeExportResult,
  ThemeInspectReport,
  ThemePayload,
  ThemeSummary,
  LoginThemePayload,
  LoginThemeState,
  WindowIconApplyResult,
} from "../../../generated/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import type { ThemeAssetChunk } from "../../../platform/uiThemeCommands";

/** 宿主打开请求里主题包这一类的 `kind`（`commands::file_open::OpenRequestKind::Theme`）。 */
export const OPEN_REQUEST_KIND_THEME = "theme";

export const themeApi = {
  inspect: (packagePath: string): Promise<ThemeInspectReport> =>
    invokeCmd(CMD.UI_THEME_INSPECT, { packagePath }),
  import: (
    packagePath: string,
    requestId: string,
    replaceThemeId: string | null,
  ): Promise<ThemeSummary> =>
    invokeCmd(CMD.UI_THEME_IMPORT, {
      packagePath,
      requestId,
      replaceThemeId,
      scopeToken: requireAccountScopeToken(),
    }),
  cancelImport: (requestId: string): Promise<void> =>
    invokeCmd(CMD.UI_THEME_IMPORT_CANCEL, { requestId }),
  list: (): Promise<ThemeSummary[]> => invokeCmd(CMD.UI_THEME_LIST),
  /** `null` = 当前生效主题。 */
  load: (themeId: string | null): Promise<ThemePayload | null> =>
    invokeCmd(CMD.UI_THEME_LOAD, { themeId }),
  readAsset: (
    themeId: string,
    assetHash: string,
    offset: number,
    length: number,
  ): Promise<ThemeAssetChunk> =>
    invokeCmd(CMD.UI_THEME_ASSET_READ, { themeId, assetHash, offset, length }),
  apply: (
    themeId: string,
    applyLayout: boolean,
    layoutBackup: JsonValue | null,
    layoutRevision: number | null,
  ): Promise<ThemeActiveState> =>
    invokeCmd(CMD.UI_THEME_APPLY, {
      themeId,
      applyLayout,
      layoutBackup,
      layoutRevision,
      scopeToken: requireAccountScopeToken(),
    }),
  revert: (): Promise<ThemeActiveState> =>
    invokeCmd(CMD.UI_THEME_REVERT, { scopeToken: requireAccountScopeToken() }),
  reset: (): Promise<ThemeActiveState> =>
    invokeCmd(CMD.UI_THEME_RESET, { scopeToken: requireAccountScopeToken() }),
  export: (
    themeId: string,
    outputPath: string,
    workspace: JsonValue | null,
  ): Promise<ThemeExportResult> =>
    invokeCmd(CMD.UI_THEME_EXPORT, {
      themeId,
      outputPath,
      workspace,
      scopeToken: requireAccountScopeToken(),
    }),
  remove: (themeId: string): Promise<ThemeActiveState | null> =>
    invokeCmd(CMD.UI_THEME_DELETE, { themeId, scopeToken: requireAccountScopeToken() }),
  loginGet: (): Promise<LoginThemePayload | null> => invokeCmd(CMD.UI_LOGIN_THEME_GET),
  loginSet: (source: LoginThemeSource): Promise<LoginThemeState> =>
    invokeCmd(CMD.UI_LOGIN_THEME_SET, { source, scopeToken: requireAccountScopeToken() }),
  loginReset: (): Promise<void> => invokeCmd(CMD.UI_LOGIN_THEME_RESET),
  /** 设备级登录页主题的选择（只读 source.json）；`null` = 从没设置过或已回官方。不需要登录。 */
  loginState: (): Promise<LoginThemeState | null> => invokeCmd(CMD.UI_LOGIN_THEME_STATE),
  loginReadAsset: (assetHash: string, offset: number, length: number): Promise<ThemeAssetChunk> =>
    invokeCmd(CMD.UI_LOGIN_THEME_ASSET_READ, { assetHash, offset, length }),
  /** 窗口、任务栏、托盘图标换成主题的 `brand.windowIcon`；`null` 还原默认。 */
  applyWindowIcon: (themeId: string | null): Promise<WindowIconApplyResult> =>
    invokeCmd(CMD.UI_THEME_WINDOW_ICON_APPLY, { themeId }),
  takeOpenRequests: (): Promise<OpenRequest[]> =>
    invokeCmd(CMD.APP_TAKE_OPEN_REQUESTS, { kind: OPEN_REQUEST_KIND_THEME }),
};
