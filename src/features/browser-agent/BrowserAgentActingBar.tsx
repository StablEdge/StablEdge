/**
 * Agent 操作内置浏览器标签时的指示条（状态见 `browserAgentActingStore`，按宿主 tab_id）。
 *
 * 页面内容是宿主的原生 WebView，盖在 `BrowserTabBody` 占位容器上；HTML 浮层盖不过它。
 * 所以指示条不浮在页面上，而是由 {@link BrowserAgentActingSlot} 放在占位区上方、参与
 * 正常布局：指示条出现时占位区变矮，`BrowserTabBody` 的 ResizeObserver 随之重发 bounds。
 *
 * 不抢焦点：不 autoFocus、不弹东西；动效只有 `sd-fade-in` 淡入（减少动效时关闭）。
 */
import { useState, type ReactNode } from "react";
import { X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useBrowserAgentActingStore } from "../../stores/browserAgentActingStore";
import { browserWebviewTabId } from "../../stores/editorTabs";
import type { BrowserEditorTab } from "../../stores/editorStore";
import { ActionButton } from "../../shared/ui/ActionButton";
import { ICON_BUTTON_CLASS } from "../../shared/ui/fieldControlStyles";
import { STATUS_DOT_BASE_CLASS } from "../../shared/ui/statusDot";
import { useActingDoneAutoDismiss } from "./useActingDoneAutoDismiss";

/** 与 `BrowserToolbar` 同高（py-1 + h-7 按钮）的一行；中性底 + 底部细线。 */
const ROW_CLASS =
  "sd-fade-in flex h-9 shrink-0 items-center gap-2 border-b border-line bg-surface px-2 text-caption";
/** 「在动」的小圆点：brand 实心，不闪烁。 */
const ACTING_DOT_CLASS = `${STATUS_DOT_BASE_CLASS} bg-brand`;
const CLOSE_ICON_SIZE = 14;

/** 宿主 step（`click` 等）→ editor 命名空间下的 i18n key；已是完整 key 时去掉命名空间前缀。 */
function stepKey(step: string): string {
  const bare = step.startsWith("editor.") ? step.slice("editor.".length) : step;
  return bare.startsWith("browserAgent.") ? bare : `browserAgent.step.${bare}`;
}

/** 标签头上的小圆点：该标签正在被 Agent 操作时显示。 */
export function BrowserAgentTabDot({ tabId }: { tabId: string }) {
  const active = useBrowserAgentActingStore((s) => s.byTab[tabId]?.active ?? false);
  if (!active) return null;
  return <span data-testid="browser-agent-tab-dot" aria-hidden className={ACTING_DOT_CLASS} />;
}

/** 指示条本体：active 时显示「正在操作 · 步骤」+ 停止；结束后显示结束原因 + 关闭。 */
export function BrowserAgentActingBar({ tabId }: { tabId: string }) {
  const { t } = useTranslation("editor");
  const acting = useBrowserAgentActingStore((s) => s.byTab[tabId]);
  const stop = useBrowserAgentActingStore((s) => s.stop);
  const dismiss = useBrowserAgentActingStore((s) => s.dismiss);
  const [stopping, setStopping] = useState(false);
  useActingDoneAutoDismiss(tabId, acting?.active, acting?.endedReason, dismiss);

  if (!acting) return null;

  if (acting.active) {
    const stepText = acting.step ? t(stepKey(acting.step), { defaultValue: "" }) : "";
    const onStop = () => {
      setStopping(true);
      void stop(tabId)
        .catch(() => false)
        .finally(() => setStopping(false));
    };
    return (
      <div role="status" data-testid="browser-agent-acting-bar" className={ROW_CLASS}>
        <span aria-hidden className={ACTING_DOT_CLASS} />
        <span className="shrink-0 text-fg">
          {t("browserAgent.acting")}
          {stepText ? ` · ${stepText}` : ""}
        </span>
        <span className="min-w-0 flex-1 truncate text-fg-muted">
          {t("browserAgent.takeOverHint")}
        </span>
        <ActionButton disabled={stopping} onClick={onStop}>
          {t("browserAgent.stop")}
        </ActionButton>
      </div>
    );
  }

  // 接手等同 dismiss：订阅 hook 已直接收起，这里再兜底不渲染。
  const reason = acting.endedReason;
  if (!reason || reason === "took_over") return null;
  return (
    <div role="status" data-testid="browser-agent-acting-bar" className={ROW_CLASS}>
      <span
        className={`min-w-0 flex-1 truncate ${reason === "error" ? "text-danger" : "text-fg-muted"}`}
      >
        {t(`browserAgent.ended.${reason}`)}
      </span>
      <button
        type="button"
        onClick={() => dismiss(tabId)}
        className={ICON_BUTTON_CLASS}
        title={t("browser.loginPrompt.dismiss")}
        aria-label={t("browser.loginPrompt.dismiss")}
      >
        <X size={CLOSE_ICON_SIZE} />
      </button>
    </div>
  );
}

/**
 * 浏览器内容区的纵向布局：指示条在上（正常流），占位容器在下占满剩余高度。
 * `key` 按标签切换，停止按钮的「按下中」状态不会串到别的标签。
 */
export function BrowserAgentActingSlot({
  tab,
  children,
}: {
  tab: BrowserEditorTab;
  children: ReactNode;
}) {
  const tabId = browserWebviewTabId(tab.id);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <BrowserAgentActingBar key={tabId} tabId={tabId} />
      <div data-testid="browser-agent-surface-slot" className="min-h-0 flex-1">
        {children}
      </div>
    </div>
  );
}
