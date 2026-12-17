import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  COMPOSER_CHIP_ON_CLASS,
  COMPOSER_ICON_BUTTON_CLASS,
} from "../chat/composer/composerClasses";
import type { VoiceDictationController } from "./useVoiceDictation";

/**
 * 输入框操作条上的麦克风：空闲时开始连续听写，听写中点它结束（正在说的这段也转出来）；
 * 开麦和收尾时显示转圈。
 * 是否显示由调用方按「设置开关 + 能力声明」决定。
 */
export function VoiceDictationButton({
  dictation,
  disabled = false,
}: {
  dictation: VoiceDictationController;
  disabled?: boolean;
}) {
  const { t } = useTranslation("chat");
  const { phase } = dictation.state;
  const recording = phase === "recording" && !dictation.sendPending;
  const busy = phase === "starting" || phase === "finishing" || dictation.sendPending;
  const label = recording ? t("voiceInput.stop") : t("voiceInput.start");
  return (
    <button
      type="button"
      data-testid="voice-dictation-button"
      // 不抢输入框焦点：转写结果要插回原来的光标处。
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void (recording ? dictation.stop() : dictation.start())}
      disabled={busy || (disabled && !recording)}
      aria-pressed={recording}
      aria-label={label}
      title={label}
      className={`${COMPOSER_ICON_BUTTON_CLASS} disabled:cursor-not-allowed disabled:opacity-50 ${
        recording ? COMPOSER_CHIP_ON_CLASS : ""
      }`}
    >
      {busy ? (
        <SlotIcon slot={ICON_SLOT.STATUS_RUNNING} size={16} className="animate-spin" />
      ) : (
        <SlotIcon slot={ICON_SLOT.COMPOSER_VOICE} size={16} />
      )}
    </button>
  );
}
