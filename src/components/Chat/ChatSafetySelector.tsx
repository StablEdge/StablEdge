/**
 * 输入框上沿最左侧的「安全确认」按钮：本对话是否在高风险工具执行前弹安全确认卡。
 *
 * 同一个按钮弹两块并排面板（排法同「能力」）：左「安全确认」在本文件，右「文件访问范围」见
 * `ChatScopePanel.tsx`；按钮上盾牌后面的小图标是本对话生效的访问范围：
 * 受限模式是一把锁，全局模式是显示器并用警示色。
 *
 * 状态全来自宿主镜像（docs/mode/手机安全档契约.md §7.1）：选档调 `thread_safety_set`，选带「默认」
 * 的那一档即回到跟随全局；底部开关改全局默认（`thread_safety_global_set`，§1.4）。都不做乐观更新，
 * 结果由事件 `thread_safety_changed` 反映。草稿（还没有 id）的选择只留在内存，首发前写入宿主。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ICON_SLOT, ShieldCheck, ShieldOff, SlotIcon } from "../../shared/ui/icons";
import { CascaderShell } from "../../shared/ui/overlay";
import {
  CHAT_DROPDOWN_CHECK,
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
  CHAT_DROPDOWN_SECTION,
  CHAT_HEADER_CHIP,
  CHAT_HEADER_CHIP_HOVER,
} from "./dropdownStyles";
import { setThreadSafety } from "../../api/threadSafety";
import { DRAFT_ACTIVATION_KEY } from "../../features/plugin-workspace/pluginActivationStore";
import {
  ACCESS_SCOPE_LOOK,
  useThreadAccessScope,
} from "../../features/thread-access-scope/accessScopeView";
import { ACCESS_SCOPE } from "../../features/thread-access-scope/constants";
import { MINUTE_MS, SAFETY_SOURCE } from "../../features/thread-safety/constants";
import { logger } from "../../platform/log";
import { useThreadAccessScopeStore } from "../../stores/threadAccessScopeStore";
import {
  enabledOf,
  levelOf,
  threadSafetyLevel,
  useThreadSafetyStore,
  type ThreadSafetyLevel,
} from "../../stores/threadSafetyStore";
import { ChatScopePanel } from "./ChatScopePanel";
import { reportSafetyFailure } from "./safetyFailure";
import { SafetyGlobalToggle } from "./SafetyGlobalToggle";

export function ChatSafetySelector({
  threadId,
  editing = false,
}: {
  threadId?: string | null;
  /** 编辑气泡里控件可能贴近视口顶部：首选向下，放不下再翻转；主输入框一律向上展开。 */
  editing?: boolean;
}) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const threadKey = threadId ?? DRAFT_ACTIVATION_KEY;
  const isDraft = threadKey === DRAFT_ACTIVATION_KEY;
  const level = useThreadSafetyStore((state) => threadSafetyLevel(state, threadKey));
  const globalLevel = useThreadSafetyStore((state) => state.globalLevel);
  const entry = useThreadSafetyStore((state) => (isDraft ? undefined : state.entries[threadKey]));
  const draftLevel = useThreadSafetyStore((state) => state.draftLevel);
  const ensureLoaded = useThreadSafetyStore((state) => state.ensureLoaded);
  const ensureScopeLoaded = useThreadAccessScopeStore((state) => state.ensureLoaded);
  const { scope } = useThreadAccessScope(threadKey);
  const enabled = enabledOf(level);

  useEffect(() => {
    void ensureLoaded();
    void ensureScopeLoaded();
  }, [ensureLoaded, ensureScopeLoaded]);

  const choose = async (next: ThreadSafetyLevel) => {
    if (isDraft) {
      useThreadSafetyStore.getState().setDraftLevel(next === globalLevel ? null : next);
      setOpen(false);
      return;
    }
    setBusy(true);
    try {
      await setThreadSafety(threadKey, next);
      setOpen(false);
    } catch (error) {
      logger.warn("[thread-safety] set failed", error);
      reportSafetyFailure(`thread-safety-set:${threadKey}`, t("picker.safety.failed"));
    } finally {
      setBusy(false);
    }
  };

  const explicit = isDraft ? draftLevel !== null : entry !== undefined;
  const phoneMinutes =
    entry?.source === SAFETY_SOURCE.MOBILE && entry.expires_at
      ? Math.max(1, Math.ceil((entry.expires_at - Date.now()) / MINUTE_MS))
      : null;
  const CurrentIcon = enabled ? ShieldCheck : ShieldOff;
  const scopeLook = ACCESS_SCOPE_LOOK[scope];
  const ScopeIcon = scopeLook.ChipIcon;

  return (
    <div className="relative shrink-0">
      <CascaderShell
        within="panel"
        open={open}
        onOpenChange={setOpen}
        placement={editing ? "bottom-start" : "top-start"}
        // 外壳透明，只负责排布：两块面板各自有底色与浮层阴影，中间留出间距；窄窗口按 min-w 收缩。
        className="flex items-start gap-2"
        style={{ maxWidth: "var(--overlay-available-width)" }}
        floatingProps={{ "data-testid": "chat-safety-popover" }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            data-testid="chat-safety-selector"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={t("picker.scope.chipLabel")}
            title={t("picker.scope.chipTitle", {
              safety: t(enabled ? "picker.safety.on" : "picker.safety.offIndicator"),
              scope: t(scopeLook.label),
            })}
            className={`${CHAT_HEADER_CHIP} ${CHAT_HEADER_CHIP_HOVER} ${
              enabled ? "text-fg-muted" : "text-warning"
            }`}
          >
            <CurrentIcon size={12} className="shrink-0" />
            <ScopeIcon
              size={12}
              data-testid="chat-scope-indicator"
              data-scope={scope}
              // 自己带颜色，不继承按钮（按钮在安全确认关掉时是警示色）：只有全局模式用警示色。
              className={`shrink-0 ${scope === ACCESS_SCOPE.FULL ? scopeLook.tone : "text-fg-muted"}`}
            />
            <SlotIcon
              slot={ICON_SLOT.COMPOSER_SELECTOR_CHEVRON}
              size={12}
              className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      >
        <div
          role="listbox"
          aria-label={t("picker.safety.label")}
          data-testid="chat-safety-panel"
          className={`w-64 min-w-[10rem] shrink ${CHAT_DROPDOWN_PANEL}`}
        >
          <div className={CHAT_DROPDOWN_SECTION}>{t("picker.safety.label")}</div>
          {[true, false].map((value) => {
            const optionLevel = levelOf(value);
            const selected = level === optionLevel;
            const Icon = value ? ShieldCheck : ShieldOff;
            return (
              <button
                key={String(value)}
                type="button"
                role="option"
                aria-selected={selected}
                disabled={busy}
                onClick={() => void choose(optionLevel)}
                className={`${CHAT_DROPDOWN_OPTION} items-start ${
                  selected ? CHAT_DROPDOWN_OPTION_SELECTED : CHAT_DROPDOWN_OPTION_HOVER
                }`}
              >
                <Icon
                  size={14}
                  className={`mt-0.5 shrink-0 ${value ? "text-success" : "text-warning"}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-fg">
                    <span className="truncate">
                      {t(value ? "picker.safety.on" : "picker.safety.off")}
                    </span>
                    {optionLevel === globalLevel && (
                      <span className="shrink-0 rounded-chat-tag bg-chat-block px-1.5 text-micro font-normal text-fg-subtle">
                        {t("picker.safety.default")}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-micro font-normal text-fg-subtle">
                    {t(value ? "picker.safety.onDesc" : "picker.safety.offDesc")}
                  </span>
                </span>
                {selected && (
                  <SlotIcon
                    slot={ICON_SLOT.COMPOSER_OPTION_CHECKED}
                    size={14}
                    className={`mt-0.5 ${CHAT_DROPDOWN_CHECK}`}
                  />
                )}
              </button>
            );
          })}
          <SafetyGlobalToggle
            note={
              phoneMinutes !== null
                ? t("safetySelector.phoneRelaxNote", { mm: phoneMinutes })
                : explicit
                  ? t("safetySelector.explicitNote")
                  : null
            }
          />
        </div>
        <ChatScopePanel threadKey={threadKey} onChosen={() => setOpen(false)} />
      </CascaderShell>
    </div>
  );
}
