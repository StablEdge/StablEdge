/**
 * 聊天模式（Agent Lite / Agent Complex / Chat / Plan / 任务 / 专注）下拉选择器。
 * 替代原先并排切换按钮，节省工具栏横向空间。
 * 档位语义见 docs/mode/会话模式与自动化任务边界.md §4：Agent Complex 是
 * UI 专属值 "complex"，发送边界映射 chat_mode="agent" + harness=true
 * （映射单一来源 entities/chat/modeTiers.ts）。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ICON_SLOT, Lock, SlotIcon, type LucideIcon } from "../../shared/ui/icons";
import type { UiChatMode } from "../../stores/chatStore";
import { UI_MODE_COMPLEX, UI_MODE_FOCUS, UI_MODE_TASK } from "../../entities/chat/modeTiers";
import { DropdownShell } from "../../shared/ui/overlay";
import { CHAT_MODE_ICONS } from "./chatModeIcons";
import { CHAT_MODE_LABEL_KEY } from "./chatModeLabels";
import {
  CHAT_DROPDOWN_CHECK,
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
  CHAT_HEADER_CHIP,
  CHAT_HEADER_CHIP_HOVER,
} from "./dropdownStyles";

const MODE_OPTION_KEYS: ReadonlyArray<{
  value: UiChatMode;
  labelKey: string;
  icon: LucideIcon;
  descriptionKey: string;
}> = [
  {
    value: "agent",
    labelKey: CHAT_MODE_LABEL_KEY.agent,
    icon: CHAT_MODE_ICONS.agent,
    descriptionKey: "mode.agentLite.desc",
  },
  {
    value: UI_MODE_COMPLEX,
    labelKey: CHAT_MODE_LABEL_KEY[UI_MODE_COMPLEX],
    icon: CHAT_MODE_ICONS[UI_MODE_COMPLEX],
    descriptionKey: "mode.agentComplex.desc",
  },
  {
    value: "chat",
    labelKey: CHAT_MODE_LABEL_KEY.chat,
    icon: CHAT_MODE_ICONS.chat,
    descriptionKey: "mode.chat.desc",
  },
  {
    value: "plan",
    labelKey: CHAT_MODE_LABEL_KEY.plan,
    icon: CHAT_MODE_ICONS.plan,
    descriptionKey: "mode.plan.desc",
  },
  {
    value: UI_MODE_TASK,
    labelKey: CHAT_MODE_LABEL_KEY[UI_MODE_TASK],
    icon: CHAT_MODE_ICONS[UI_MODE_TASK],
    descriptionKey: "mode.task.desc",
  },
  {
    value: UI_MODE_FOCUS,
    labelKey: CHAT_MODE_LABEL_KEY[UI_MODE_FOCUS],
    icon: CHAT_MODE_ICONS[UI_MODE_FOCUS],
    descriptionKey: "mode.focus.desc",
  },
];

interface ChatModeSelectorProps {
  value: UiChatMode;
  onChange: (mode: UiChatMode) => void;
  /** 窄输入栏只显示图标，把横向空间留给模型名和发送操作。 */
  compact?: boolean;
  /** 专注进行中：模式固定，结束专注后才能切换。 */
  locked?: boolean;
}

export function ChatModeSelector({
  value,
  onChange,
  compact = false,
  locked = false,
}: ChatModeSelectorProps) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const modeOptions = MODE_OPTION_KEYS.map((opt) => ({
    ...opt,
    label: t(opt.labelKey),
    description: t(opt.descriptionKey),
  }));
  const current = modeOptions.find((o) => o.value === value) ?? modeOptions[0];
  const CurrentIcon = current.icon;

  if (locked) {
    return (
      <div className={`${CHAT_HEADER_CHIP} shrink-0 text-fg-muted`} title={t("mode.focus.locked")}>
        <CurrentIcon size={12} className="shrink-0" />
        {!compact && <span className="whitespace-nowrap">{current.label}</span>}
        <Lock size={11} className="shrink-0" aria-label={t("mode.focus.locked")} />
      </div>
    );
  }

  return (
    <div className="relative shrink-0">
      <DropdownShell
        within="panel"
        open={open}
        onOpenChange={setOpen}
        placement="bottom-start"
        className={`min-w-[9rem] overflow-y-auto ${CHAT_DROPDOWN_PANEL}`}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            className={`${CHAT_HEADER_CHIP} ${CHAT_HEADER_CHIP_HOVER} text-fg-muted hover:text-fg`}
            title={current.description}
            aria-haspopup="listbox"
            aria-expanded={open}
          >
            <CurrentIcon size={12} className="shrink-0" />
            {/* 窄容器（岛胶囊）里不许折行成两行，宁可让旁边的模型名截断。 */}
            {!compact && <span className="whitespace-nowrap">{current.label}</span>}
            <SlotIcon
              slot={ICON_SLOT.COMPOSER_SELECTOR_CHEVRON}
              size={12}
              className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      >
        {modeOptions.map((opt) => {
          const Icon = opt.icon;
          const selected = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={selected}
              title={opt.description}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
              className={`${CHAT_DROPDOWN_OPTION} ${
                selected ? CHAT_DROPDOWN_OPTION_SELECTED : CHAT_DROPDOWN_OPTION_HOVER
              }`}
            >
              <Icon size={12} className={`shrink-0 ${selected ? "text-chat-selected-fg" : ""}`} />
              <span className="flex-1">{opt.label}</span>
              {selected && (
                <SlotIcon
                  slot={ICON_SLOT.COMPOSER_OPTION_CHECKED}
                  size={12}
                  className={CHAT_DROPDOWN_CHECK}
                />
              )}
            </button>
          );
        })}
      </DropdownShell>
    </div>
  );
}
