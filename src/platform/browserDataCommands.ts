/**
 * tap_data 域（编辑主页配置 + 浏览历史 / 浏览次数统计 DB）与内嵌浏览器多身份
 * （`browser_identity_*`、旧 profile 迁移）、密码保管箱（`browser_credential_*`）的命令
 * args / result 契约。入参 / 返回均由 `CommandSignatures` 推导。
 *
 * 与 `secretEnvCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典，
 * 这里的键与 `CMD.TAP_CONFIG_*` / `CMD.BROWSER_HISTORY_*` / `CMD.BROWSER_VISIT_STATS_LIST` /
 * `CMD.BROWSER_DATA_CLEAR` / `CMD.BROWSER_IDENTITY_*` / `CMD.BROWSER_LEGACY_PROFILE_*` /
 * `CMD.BROWSER_CREDENTIAL_*` 的值一一对应。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as GeneratedCommands } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type TapConfigGetCommand = GeneratedCommands["tapConfigGet"];
type TapConfigSaveCommand = GeneratedCommands["tapConfigSave"];
type BrowserHistoryListCommand = GeneratedCommands["browserHistoryList"];
type BrowserHistoryRecordCommand = GeneratedCommands["browserHistoryRecord"];
type BrowserHistoryClearCommand = GeneratedCommands["browserHistoryClear"];
type BrowserVisitStatsListCommand = GeneratedCommands["browserVisitStatsList"];
type BrowserDataClearCommand = GeneratedCommands["browserDataClear"];
type BrowserIdentityListCommand = GeneratedCommands["browserIdentityList"];
type BrowserIdentityCreateCommand = GeneratedCommands["browserIdentityCreate"];
type BrowserIdentityRenameCommand = GeneratedCommands["browserIdentityRename"];
type BrowserIdentityDeleteCommand = GeneratedCommands["browserIdentityDelete"];
type BrowserLegacyProfileStatusCommand = GeneratedCommands["browserLegacyProfileStatus"];
type BrowserLegacyProfileChooseCommand = GeneratedCommands["browserLegacyProfileChoose"];
type BrowserCredentialListCommand = GeneratedCommands["browserCredentialList"];
type BrowserCredentialUpsertCommand = GeneratedCommands["browserCredentialUpsert"];
type BrowserCredentialDeleteCommand = GeneratedCommands["browserCredentialDelete"];
type BrowserCredentialFindForDomainCommand = GeneratedCommands["browserCredentialFindForDomain"];
type BrowserCredentialAutofillCommand = GeneratedCommands["browserCredentialAutofill"];

export interface BrowserDataCommandContracts {
  tap_config_get: { result: GeneratedCommandResult<TapConfigGetCommand> };
  tap_config_save: {
    args: {
      configJson: Parameters<TapConfigSaveCommand>[0];
      scopeToken: Parameters<TapConfigSaveCommand>[1];
    };
    result: GeneratedCommandResult<TapConfigSaveCommand>;
  };
  browser_history_list: {
    args: { limit: Parameters<BrowserHistoryListCommand>[0] };
    result: GeneratedCommandResult<BrowserHistoryListCommand>;
  };
  browser_history_record: {
    args: {
      url: Parameters<BrowserHistoryRecordCommand>[0];
      title: Parameters<BrowserHistoryRecordCommand>[1];
      ts: Parameters<BrowserHistoryRecordCommand>[2];
      typed?: Parameters<BrowserHistoryRecordCommand>[3];
    };
    result: GeneratedCommandResult<BrowserHistoryRecordCommand>;
  };
  browser_history_clear: {
    args: { scopeToken: Parameters<BrowserHistoryClearCommand>[0] };
    result: GeneratedCommandResult<BrowserHistoryClearCommand>;
  };
  browser_visit_stats_list: {
    args: { limit: Parameters<BrowserVisitStatsListCommand>[0] };
    result: GeneratedCommandResult<BrowserVisitStatsListCommand>;
  };
  browser_data_clear: {
    args: {
      kinds: Parameters<BrowserDataClearCommand>[0];
      scopeToken: Parameters<BrowserDataClearCommand>[1];
    };
    result: GeneratedCommandResult<BrowserDataClearCommand>;
  };
  browser_identity_list: {
    args: { defaultName: Parameters<BrowserIdentityListCommand>[0] };
    result: GeneratedCommandResult<BrowserIdentityListCommand>;
  };
  browser_identity_create: {
    args: {
      id: Parameters<BrowserIdentityCreateCommand>[0];
      name: Parameters<BrowserIdentityCreateCommand>[1];
      colorTag: Parameters<BrowserIdentityCreateCommand>[2];
      scopeToken: Parameters<BrowserIdentityCreateCommand>[3];
    };
    result: GeneratedCommandResult<BrowserIdentityCreateCommand>;
  };
  browser_identity_rename: {
    args: {
      id: Parameters<BrowserIdentityRenameCommand>[0];
      name: Parameters<BrowserIdentityRenameCommand>[1];
      scopeToken: Parameters<BrowserIdentityRenameCommand>[2];
    };
    result: GeneratedCommandResult<BrowserIdentityRenameCommand>;
  };
  browser_identity_delete: {
    args: {
      id: Parameters<BrowserIdentityDeleteCommand>[0];
      scopeToken: Parameters<BrowserIdentityDeleteCommand>[1];
    };
    result: GeneratedCommandResult<BrowserIdentityDeleteCommand>;
  };
  browser_legacy_profile_status: {
    result: GeneratedCommandResult<BrowserLegacyProfileStatusCommand>;
  };
  browser_legacy_profile_choose: {
    args: { choice: Parameters<BrowserLegacyProfileChooseCommand>[0] };
    result: GeneratedCommandResult<BrowserLegacyProfileChooseCommand>;
  };
  /** `owner` 缺省 `user`；设置页 agent 账号列表传 `"agent"`。 */
  browser_credential_list: {
    args: { owner: Parameters<BrowserCredentialListCommand>[0] };
    result: GeneratedCommandResult<BrowserCredentialListCommand>;
  };
  browser_credential_upsert: {
    args: {
      id: Parameters<BrowserCredentialUpsertCommand>[0];
      domain: Parameters<BrowserCredentialUpsertCommand>[1];
      username: Parameters<BrowserCredentialUpsertCommand>[2];
      password: Parameters<BrowserCredentialUpsertCommand>[3];
      owner: Parameters<BrowserCredentialUpsertCommand>[4];
      scopeToken: Parameters<BrowserCredentialUpsertCommand>[5];
    };
    result: GeneratedCommandResult<BrowserCredentialUpsertCommand>;
  };
  browser_credential_delete: {
    args: {
      id: Parameters<BrowserCredentialDeleteCommand>[0];
      scopeToken: Parameters<BrowserCredentialDeleteCommand>[1];
    };
    result: GeneratedCommandResult<BrowserCredentialDeleteCommand>;
  };
  browser_credential_find_for_domain: {
    args: {
      domain: Parameters<BrowserCredentialFindForDomainCommand>[0];
      owner: Parameters<BrowserCredentialFindForDomainCommand>[1];
    };
    result: GeneratedCommandResult<BrowserCredentialFindForDomainCommand>;
  };
  browser_credential_autofill: {
    args: {
      tabId: Parameters<BrowserCredentialAutofillCommand>[0];
      credentialId: Parameters<BrowserCredentialAutofillCommand>[1];
    };
    result: GeneratedCommandResult<BrowserCredentialAutofillCommand>;
  };
}
