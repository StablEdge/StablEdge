import { Check, Loader2, X } from "../../shared/ui/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { VOICE_END_CODE } from "../../platform/voiceErrorCodes";
import { COMPOSER_ICON_BUTTON_CLASS } from "../chat/composer/composerClasses";
import { VOICE_LEVEL_HISTORY } from "./constants";
import { dictationErrorKey, pendingCount, type DictationState } from "./dictationState";
import { MicPermissionSettingsButton } from "./MicPermissionSettingsButton";
import type { VoiceDictationController } from "./useVoiceDictation";
import { DISPLAY_NAME } from "../../platform/buildFlavor";

const MS_PER_SECOND = 1_000;
const SECONDS_PER_MINUTE = 60;
/** 波形柱的最低高度（百分比），静音时也留一条基线。 */
const BAR_MIN_PERCENT = 8;
const BAR_FULL_PERCENT = 100;

function formatElapsed(ms: number): string {
  const total = Math.floor(ms / MS_PER_SECOND);
  const minutes = Math.floor(total / SECONDS_PER_MINUTE);
  const seconds = String(total % SECONDS_PER_MINUTE).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function Waveform({ levels }: { levels: number[] }) {
  const { t } = useTranslation("chat");
  const padding = new Array<number>(Math.max(0, VOICE_LEVEL_HISTORY - levels.length)).fill(0);
  const padded = [...padding, ...levels];
  return (
    <div
      role="img"
      aria-label={t("voiceInput.waveform")}
      className="flex h-6 min-w-0 flex-1 items-center gap-[2px] overflow-hidden"
    >
      {padded.map((level, index) => (
        <span
          key={index}
          className="w-[3px] shrink-0 rounded-full bg-brand-500 transition-[height] duration-75"
          style={{
            height: `${Math.max(BAR_MIN_PERCENT, Math.min(BAR_FULL_PERCENT, level * BAR_FULL_PERCENT))}%`,
          }}
        />
      ))}
    </div>
  );
}

/** 录音中波形右边的一句状态：倒计时 > 单段失败 > 转写中段数；都没有就不显示。 */
function recordingNote(
  state: DictationState,
  t: (key: string, options?: Record<string, unknown>) => string,
): { text: string; warn: boolean } | null {
  const { countdown } = state;
  if (countdown) {
    const seconds = Math.ceil(countdown.remainingMs / MS_PER_SECOND);
    const key =
      countdown.reason === VOICE_END_CODE.SESSION_LIMIT
        ? "voiceInput.countdown.sessionLimit"
        : "voiceInput.countdown.idle";
    return { text: t(key, { seconds }), warn: true };
  }
  if (state.segmentErrorCode) return { text: t("voiceInput.segmentFailed"), warn: true };
  const count = pendingCount(state);
  if (count > 0) return { text: t("voiceInput.transcribingCount", { count }), warn: false };
  return null;
}

/**
 * 输入框上方的听写条：录音中显示取消、波形、时长、状态和完成；开麦与收尾时显示转圈和取消；
 * 出错显示原因。
 */
export function VoiceDictationStrip({ dictation }: { dictation: VoiceDictationController }) {
  const { t } = useTranslation("chat");
  const { state } = dictation;
  if (state.phase === "idle") return null;

  const iconButton = (onClick: () => void, label: string, icon: ReactNode) => (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      aria-label={label}
      title={label}
      className={COMPOSER_ICON_BUTTON_CLASS}
    >
      {icon}
    </button>
  );
  const cancelButton = iconButton(
    () => void dictation.cancel(),
    t("voiceInput.cancel"),
    <X size={14} />,
  );

  if (state.phase === "error") {
    return (
      <div
        data-testid="voice-dictation-error"
        className="mb-2 flex items-center gap-2 text-caption text-danger"
        title={state.errorDetail || undefined}
      >
        <span className="min-w-0 flex-1 truncate">
          {t(dictationErrorKey(state.errorCode), { brand: DISPLAY_NAME })}
        </span>
        <MicPermissionSettingsButton errorCode={state.errorCode} />
        {iconButton(dictation.dismissError, t("voiceInput.dismiss"), <X size={14} />)}
      </div>
    );
  }

  if (state.phase === "recording" && !dictation.sendPending) {
    const note = recordingNote(state, t);
    return (
      <div data-testid="voice-dictation-recording" className="mb-2 flex items-center gap-2">
        {cancelButton}
        <Waveform levels={state.levels} />
        {note && (
          <span
            data-testid="voice-dictation-note"
            aria-live="polite"
            className={`shrink-0 text-caption ${note.warn ? "text-warning" : "text-fg-muted"}`}
          >
            {note.text}
          </span>
        )}
        <span className="shrink-0 tabular-nums text-caption text-fg-muted">
          {formatElapsed(state.elapsedMs)}
        </span>
        {iconButton(() => void dictation.stop(), t("voiceInput.stop"), <Check size={14} />)}
      </div>
    );
  }

  const busyKey =
    state.phase === "starting" && !dictation.sendPending
      ? "voiceInput.starting"
      : dictation.sendPending
        ? "voiceInput.sendPending"
        : "voiceInput.finishing";
  return (
    <div
      data-testid="voice-dictation-busy"
      aria-live="polite"
      className="mb-2 flex items-center gap-2 text-caption text-fg-muted"
    >
      <Loader2 size={14} className="shrink-0 animate-spin" />
      <span className="min-w-0 flex-1 truncate">{t(busyKey, { count: pendingCount(state) })}</span>
      {cancelButton}
    </div>
  );
}
