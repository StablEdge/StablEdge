/**
 * 两个宿主命令的调用：`plugin_chat_chip_resolve`（放入前解析、复制附件）与
 * `plugin_chat_chip_list`（已启用插件声明的包裹）。命令与出入参类型都取协议生成产物，
 * 经 `CMD` / `CommandContracts`（契约见 platform/pluginChatChipCommands.ts）调用。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { getLocale } from "../../../i18n";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import {
  PLUGIN_CHIP_FILES_MAX,
  PLUGIN_CHIP_LABEL_MAX_CHARS,
  PLUGIN_CHIP_REF_MAX_CHARS,
  PLUGIN_CHIP_TEXT_MAX_CHARS,
} from "./constants";
import type {
  PluginChatChip,
  PluginChatChipDecl,
  PluginChatChipOverrides,
  PluginChipRequest,
} from "./hostTypes";

function tooLong(value: string | null | undefined, max: number): boolean {
  return typeof value === "string" && Array.from(value).length > max;
}

/** 超出上限的覆盖字段名；都没超时为 null。宿主同样校验，这里先拦一道，超限拒绝不截断。 */
export function overridesOverLimit(overrides: PluginChatChipOverrides | undefined): string | null {
  if (!overrides) return null;
  if (tooLong(overrides.label, PLUGIN_CHIP_LABEL_MAX_CHARS)) return "label";
  if (tooLong(overrides.ref, PLUGIN_CHIP_REF_MAX_CHARS)) return "ref";
  if (tooLong(overrides.text, PLUGIN_CHIP_TEXT_MAX_CHARS)) return "text";
  if ((overrides.files?.length ?? 0) > PLUGIN_CHIP_FILES_MAX) return "files";
  return null;
}

/** 调宿主 plugin_chat_chip_resolve，拿到可直接放入的包裹（附件已复制好）。 */
export function resolvePluginChip(
  req: PluginChipRequest,
  threadId: string,
): Promise<PluginChatChip> {
  const over = overridesOverLimit(req.overrides);
  if (over) {
    return Promise.reject(
      new CommandError({
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_TOO_LARGE,
        message: `overrides.${over} over limit`,
        retryable: false,
      }),
    );
  }
  return invokeCmd(CMD.PLUGIN_CHAT_CHIP_RESOLVE, {
    pluginId: req.pluginId,
    chipId: req.chipId,
    threadId,
    overrides: req.overrides ?? null,
    locale: getLocale(),
    scopeToken: requireAccountScopeToken(),
  });
}

/** 列出所有已启用插件声明的包裹。 */
export function listPluginChatChips(): Promise<PluginChatChipDecl[]> {
  return invokeCmd(CMD.PLUGIN_CHAT_CHIP_LIST, { locale: getLocale() });
}
