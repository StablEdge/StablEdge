import { useTranslation } from "react-i18next";
import { Loader2 } from "../../shared/ui/icons";
import { channelErrorHuman } from "./channelErrorHuman";
import { CHAT_BUTTON_SOFT_CLASS } from "./remoteControlStyles";
import type { ConnectionTestState } from "./useConnectionTest";

const ICON = 12;

/**
 * 「测试连接」一行：按钮 + 一句结果（H10）。详情「连接与凭据」和向导第 2 步共用。
 * 失败是红字，其余灰；`hintKey` 是还没测过时的那句说明。
 */
export function ConnectionTestRow({
  state,
  disabled,
  busy = false,
  hintKey = "channel.test.hint",
  onRun,
  className = "mt-3",
}: {
  state: ConnectionTestState;
  disabled: boolean;
  /** 测试之前的准备（向导里先保存）也算在跑。 */
  busy?: boolean;
  hintKey?: string;
  onRun: () => void;
  className?: string;
}) {
  const { t } = useTranslation("kb");
  const running = busy || state.phase === "running";
  return (
    <div
      className={`flex flex-wrap items-center gap-2.5 ${className}`}
      data-testid="connection-test"
    >
      <button
        type="button"
        disabled={running || disabled}
        onClick={onRun}
        className={CHAT_BUTTON_SOFT_CLASS}
      >
        {running && <Loader2 size={ICON} className="animate-spin" />}
        {t("channel.test.run")}
      </button>
      <span
        role="status"
        className={`min-w-0 flex-1 text-caption ${state.phase === "fail" ? "text-danger" : "text-fg-muted"}`}
      >
        {state.phase === "idle" && !busy && t(hintKey)}
        {(state.phase === "running" || (busy && state.phase === "idle")) &&
          t("channel.test.running")}
        {state.phase === "ok" && t("channel.test.ok")}
        {state.phase === "timeout" && t("channel.test.timeout")}
        {state.phase === "fail" &&
          t("channel.test.fail", { reason: channelErrorHuman(state.code, t) })}
      </span>
    </div>
  );
}
