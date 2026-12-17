/**
 * 安全按钮弹出面板的右块「文件访问范围」：本对话的 Agent 能直接读写哪些位置。
 *
 * - 两个选项与「设置 > Agent > 文件访问范围」同一套词；与全局相同的那项带「默认」标签，选它即回到
 *   跟随全局。对话单独设的值一直保留到手动改回或删对话。
 * - 本对话的值在宿主（docs/events.md §2.61）：选项调 `thread_access_scope_set`，不做乐观更新，结果由
 *   事件 `thread_access_scope_changed` 反映。草稿（还没有 id）的选择只留在内存，首发前写入宿主。
 * - 底部开关改的是全局值，就是用户配置的 `accessScope`，与设置页同一个写入口。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Globe } from "../../shared/ui/icons";
import { setThreadAccessScope } from "../../api/threadAccessScope";
import {
  ACCESS_SCOPE_LOOK,
  useThreadAccessScope,
} from "../../features/thread-access-scope/accessScopeView";
import { ACCESS_SCOPE, ACCESS_SCOPE_OPTIONS } from "../../features/thread-access-scope/constants";
import { logger } from "../../platform/log";
import { SwitchTrack } from "../../shared/ui/Switch";
import { useConfigStore } from "../../stores/configStore";
import {
  useThreadAccessScopeStore,
  type ThreadAccessScopeValue,
} from "../../stores/threadAccessScopeStore";
import {
  CHAT_DROPDOWN_CHECK,
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
  CHAT_DROPDOWN_SECTION,
} from "./dropdownStyles";
import { reportSafetyFailure } from "./safetyFailure";

export function ChatScopePanel({
  threadKey,
  onChosen,
}: {
  /** 对话 id，草稿用草稿键。 */
  threadKey: string;
  /** 选好一项之后收起整个浮层。 */
  onChosen: () => void;
}) {
  const { t } = useTranslation("chat");
  const [busy, setBusy] = useState(false);
  const { scope, globalScope, explicit } = useThreadAccessScope(threadKey);
  const updateScope = useConfigStore((state) => state.updateScope);

  const choose = async (next: ThreadAccessScopeValue) => {
    const local = next === globalScope ? null : next;
    if (useThreadAccessScopeStore.getState().chooseLocal(threadKey, local)) {
      onChosen();
      return;
    }
    setBusy(true);
    try {
      await setThreadAccessScope(threadKey, next);
      onChosen();
    } catch (error) {
      logger.warn("[thread-access-scope] set failed", error);
      reportSafetyFailure(`thread-access-scope-set:${threadKey}`, t("picker.scope.failed"));
    } finally {
      setBusy(false);
    }
  };

  const globalFull = globalScope === ACCESS_SCOPE.FULL;
  const toggleGlobal = async () => {
    setBusy(true);
    try {
      await updateScope(globalFull ? ACCESS_SCOPE.RESTRICTED : ACCESS_SCOPE.FULL);
    } catch (error) {
      logger.warn("[thread-access-scope] global set failed", error);
      reportSafetyFailure("thread-access-scope-global", t("scopeSelector.globalToggle.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="listbox"
      aria-label={t("picker.scope.label")}
      data-testid="chat-scope-panel"
      className={`w-64 min-w-[10rem] shrink ${CHAT_DROPDOWN_PANEL}`}
    >
      <div className={CHAT_DROPDOWN_SECTION}>{t("picker.scope.label")}</div>
      {ACCESS_SCOPE_OPTIONS.map((value) => {
        const { Icon, tone, label, desc } = ACCESS_SCOPE_LOOK[value];
        const selected = scope === value;
        return (
          <button
            key={value}
            type="button"
            role="option"
            aria-selected={selected}
            disabled={busy}
            onClick={() => void choose(value)}
            className={`${CHAT_DROPDOWN_OPTION} items-start ${
              selected ? CHAT_DROPDOWN_OPTION_SELECTED : CHAT_DROPDOWN_OPTION_HOVER
            }`}
          >
            <Icon size={14} className={`mt-0.5 shrink-0 ${tone}`} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-fg">
                <span className="truncate">{t(label)}</span>
                {value === globalScope && (
                  <span className="shrink-0 rounded-chat-tag bg-chat-block px-1.5 text-micro font-normal text-fg-subtle">
                    {t("picker.safety.default")}
                  </span>
                )}
              </span>
              <span className="block truncate text-micro font-normal text-fg-subtle">
                {t(desc)}
              </span>
            </span>
            {selected && <Check size={14} className={`mt-0.5 ${CHAT_DROPDOWN_CHECK}`} />}
          </button>
        );
      })}
      <div className="mt-1 border-t border-chat-divider pt-1">
        <button
          type="button"
          role="switch"
          aria-checked={globalFull}
          aria-busy={busy}
          disabled={busy}
          onClick={() => void toggleGlobal()}
          title={t("scopeSelector.globalToggle.hint")}
          className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-hover disabled:opacity-50"
          data-testid="chat-scope-global-toggle"
        >
          <Globe size={14} className="shrink-0 text-fg-subtle" />
          <span className="min-w-0 flex-1 truncate text-fg">
            {t("scopeSelector.globalToggle.label")}
          </span>
          <SwitchTrack checked={globalFull} size="sm" animated />
        </button>
        {explicit && (
          <p className="px-3 pb-1.5 text-micro text-fg-subtle" data-testid="chat-scope-note">
            {t("safetySelector.explicitNote")}
          </p>
        )}
      </div>
    </div>
  );
}
