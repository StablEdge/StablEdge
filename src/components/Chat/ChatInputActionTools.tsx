import { type ReactNode } from "react";
import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ModelSelector } from "./ModelSelector";
import { THINKING_BUTTON, thinkingButtonMode } from "../../stores/modelCatalog";
import { resolveThreadModelKey, useModelStore } from "../../stores/modelStore";
import { ComposerAttachButton } from "../../features/chat/composer/ComposerAttachButton";
import {
  COMPOSER_CHIP_CLASS,
  COMPOSER_CHIP_OFF_CLASS,
  COMPOSER_CHIP_ON_CLASS,
} from "../../features/chat/composer/composerClasses";

export interface ChatInputActionToolsProps {
  variant: "general" | "builder";
  threadId?: string | null;
  enableThinking: boolean;
  setEnableThinking: (enabled: boolean) => void;
  onFilePick: () => void | Promise<void>;
  /** 给了就让附件按钮先弹出「文件 / 文件夹」再打开对应的系统选择窗。 */
  onFolderPick?: () => void | Promise<void>;
  /** 截图按钮（「思考」右边）；只有主输入框在 Windows 上传。参数是工具条是否处于紧凑模式。 */
  screenshotControl?: (compact: boolean) => ReactNode;
  /** Builder：受控模型选择器等左侧扩展。 */
  leadingExtras?: ReactNode;
  /** 紧凑：思考只留图标、截图收成图标。 */
  compact: boolean;
  /** 放在框外上沿（一行模式）：附件菜单改成向下弹。 */
  inHeader?: boolean;
}

/**
 * 输入框的工具组：附件、模型、思考、截图（顺序照现在的界面）。平时在框内操作条左侧；
 * 一行模式（P-039 第二步）时整组搬到框外上沿，由 ChatComposer 决定放哪。
 */
export function ChatInputActionTools({
  variant,
  threadId,
  enableThinking,
  setEnableThinking,
  onFilePick,
  onFolderPick,
  screenshotControl,
  leadingExtras,
  compact,
  inHeader = false,
}: ChatInputActionToolsProps) {
  const { t } = useTranslation("chat");
  // 普通对话按这个对话用的模型的思考能力显示按钮（P-010）；能力不知道照现状。团队版 DAB 也下发同名扁平字段，
  // 进 domode 要等 MH 的思考字段覆盖表（桌面 A5），在此之前这段只在 Me 线。
  // Builder 用自己的受控模型选择器，不在这里判断。
  const thinkingMode = useModelStore((state) =>
    variant === "general"
      ? thinkingButtonMode(
          state.models.find((model) => model.key === resolveThreadModelKey(state, threadId))
            ?.thinking,
        )
      : THINKING_BUTTON.NORMAL,
  );
  const thinkingLocked = thinkingMode === THINKING_BUTTON.LOCKED_ON;
  const thinkingOn = enableThinking || thinkingLocked;
  const showThinking =
    (variant === "general" || variant === "builder") && thinkingMode !== THINKING_BUTTON.HIDDEN;

  return (
    <>
      <ComposerAttachButton
        onFilePick={onFilePick}
        onFolderPick={onFolderPick}
        menuBelow={inHeader}
      />
      {/* 准入状态只限制推理发送；模型目录仍须可浏览与刷新。按 thread 读写选择。 */}
      {variant === "general" && <ModelSelector compact threadId={threadId} />}
      {leadingExtras}
      {showThinking && (
        <button
          type="button"
          onClick={() => setEnableThinking(!enableThinking)}
          disabled={thinkingLocked}
          className={`${COMPOSER_CHIP_CLASS} ${compact ? "w-6" : "pl-2 pr-2.5"} ${
            thinkingOn ? COMPOSER_CHIP_ON_CLASS : COMPOSER_CHIP_OFF_CLASS
          }`}
          title={
            thinkingLocked
              ? t("input.thinkingLockedTooltip")
              : thinkingOn
                ? t("input.thinkingOnTooltip")
                : t("input.thinkingOffTooltip")
          }
          aria-pressed={thinkingOn}
        >
          <SlotIcon slot={ICON_SLOT.COMPOSER_THINKING} size={12} />
          {!compact && <span>{t("input.thinking")}</span>}
        </button>
      )}
      {screenshotControl?.(compact)}
    </>
  );
}
