/**
 * 「让 Agent 处理 ▾」/「让 Agent 帮我提交 ▾」（§4.9.2）：复制到对话框，或在新的对话框里打开。
 * 两种去向都只把文字写进输入框，不自动发送。有多个对话分屏时先让用户挑写进哪一个；
 * 没有已挂载的输入框时「复制到对话框」置灰并说明原因。
 */
import { useState } from "react";
import { Bot, ChevronDown } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { ComposerTargetChoices } from "../chat/ComposerTargetChoices";
import { useComposerTargets } from "../chat/composerTargets";
import type { AssistTarget } from "./gitAssist";

const ITEM =
  "block w-full rounded px-2 py-1 text-left text-caption text-fg-secondary enabled:hover:bg-surface-hover enabled:hover:text-fg disabled:opacity-50";

const TRIGGER =
  "flex items-center gap-1 rounded-lg px-3 py-1.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50";
/** 状态栏里的小号入口（CI 失败旁）。 */
const TRIGGER_COMPACT =
  "flex shrink-0 items-center gap-0.5 rounded px-1 text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-60";

export function AssistMenu({
  onPick,
  disabled,
  testId = "git-assist",
  compact = false,
  labelKey = "gitActions.assist.button",
}: {
  onPick: (target: AssistTarget) => void;
  disabled?: boolean;
  testId?: string;
  compact?: boolean;
  /** 触发按钮文案（`workspace` 命名空间的 i18n 键）。 */
  labelKey?: string;
}) {
  const { t } = useTranslation("workspace");
  const [open, setOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const targets = useComposerTargets();
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setChoosing(false);
  };
  const pick = (target: AssistTarget) => {
    changeOpen(false);
    onPick(target);
  };
  const compose = () => {
    if (targets.length === 1) pick({ kind: "compose", threadId: targets[0].threadId });
    else setChoosing(true);
  };
  const noComposer = targets.length === 0;

  return (
    <DropdownShell
      open={open}
      onOpenChange={changeOpen}
      placement="top-start"
      offset={4}
      role="menu"
      className="w-56 rounded-lg border border-line bg-surface-elevated p-1 shadow-lg"
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          data-testid={testId}
          disabled={disabled}
          title={t(labelKey)}
          aria-haspopup="menu"
          aria-expanded={open}
          className={compact ? TRIGGER_COMPACT : TRIGGER}
        >
          <Bot size={compact ? 11 : 14} aria-hidden="true" />
          {compact ? null : t(labelKey)}
          <ChevronDown size={compact ? 10 : 12} aria-hidden="true" />
        </button>
      )}
    >
      {choosing ? (
        <ComposerTargetChoices
          layout="list"
          targets={targets}
          onPick={(threadId) => pick({ kind: "compose", threadId })}
          onCancel={() => setChoosing(false)}
        />
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            data-testid={`${testId}-compose`}
            disabled={noComposer}
            title={noComposer ? t("gitActions.assist.noComposer") : undefined}
            onClick={compose}
            className={ITEM}
          >
            {t("gitActions.assist.toComposer")}
            {noComposer ? (
              <span className="block text-micro text-fg-subtle">
                {t("gitActions.assist.noComposer")}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid={`${testId}-new`}
            onClick={() => pick({ kind: "new" })}
            className={ITEM}
          >
            {t("gitActions.assist.toNewChat")}
          </button>
        </>
      )}
    </DropdownShell>
  );
}
