import type { ReactElement } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PopoverShell } from "../../../shared/ui/overlay/PopoverShell";
import { openCardTimeoutSettings } from "./cardTimeoutSettingsNav";
import {
  HINT_POPOVER_CLASS,
  HINT_POPOVER_LEAVE_DELAY_S,
  HINT_POPOVER_LINK_CLASS,
} from "./constants";

/**
 * 等待时限相关的悬停浮层：几行说明 + 末尾一个「在设置里调整等待时限」链接。
 * 原生 title 点不了，所以倒计时短标和不限时开关都改用这个可交互浮层（写法同用量环）。
 * 浮层里的文字同时写进触发元素的 `aria-description`，读屏和测试都不依赖浮层展开。
 */
export function TimeoutHintPopover({
  lines,
  children,
}: {
  lines: readonly string[];
  children: ReactElement;
}) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const content = (
    <div className={HINT_POPOVER_CLASS} data-testid="card-timeout-hint">
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
      <button
        type="button"
        data-testid="card-timeout-settings-link"
        className={HINT_POPOVER_LINK_CLASS}
        onClick={() => {
          setOpen(false);
          openCardTimeoutSettings();
        }}
      >
        {t("decision.deadline.settingsLink")}
      </button>
    </div>
  );
  return (
    <PopoverShell
      within="panel"
      open={open}
      onOpenChange={setOpen}
      placement="top"
      mouseLeaveDelay={HINT_POPOVER_LEAVE_DELAY_S}
      content={content}
    >
      {children}
    </PopoverShell>
  );
}
