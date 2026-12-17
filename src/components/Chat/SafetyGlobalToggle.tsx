/**
 * 安全档菜单底部的全局默认开关（docs/mode/手机安全档契约.md §1.4）：与「设置 > Agent」同一个状态，
 * 都只调宿主命令 `thread_safety_global_set`。值只读镜像 `globalLevel`，不做乐观更新；写入中显示
 * 加载态，失败提示。点整行切换，菜单不收起。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Globe } from "../../shared/ui/icons";
import { setGlobalSafety } from "../../api/threadSafety";
import { logger } from "../../platform/log";
import { reportSafetyFailure } from "./safetyFailure";
import { enabledOf, useThreadSafetyStore } from "../../stores/threadSafetyStore";
import { SwitchTrack } from "../../shared/ui/Switch";

export function SafetyGlobalToggle({ note }: { note: string | null }) {
  const { t } = useTranslation("chat");
  const on = useThreadSafetyStore((state) => enabledOf(state.globalLevel));
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    try {
      await setGlobalSafety(!on);
    } catch (error) {
      logger.warn("[thread-safety] global set failed", error);
      reportSafetyFailure("thread-safety-global", t("safetySelector.globalToggle.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1 border-t border-chat-divider pt-1">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-busy={busy}
        disabled={busy}
        onClick={() => void toggle()}
        title={t("safetySelector.globalToggle.hint")}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-hover disabled:opacity-50"
        data-testid="chat-safety-global-toggle"
      >
        <Globe size={14} className="shrink-0 text-fg-subtle" />
        <span className="min-w-0 flex-1 truncate text-fg">
          {t("safetySelector.globalToggle.label")}
        </span>
        <SwitchTrack checked={on} size="sm" animated />
      </button>
      {note && (
        <p className="px-3 pb-1.5 text-micro text-fg-subtle" data-testid="chat-safety-note">
          {note}
        </p>
      )}
    </div>
  );
}
