/**
 * 截图快捷键录制框：点一下开始录，按下组合键就保存。
 *
 * 录制期间让宿主先注销当前的全局快捷键（否则按下原来的组合会被系统直接吃掉、弹出框选），
 * 结束、失焦或卸载时恢复。保存失败时旧键不变，框里显示原因。
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { getModKeyLabel } from "../../../i18n/modKey";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { CommandError } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { screenshotHotkeySuspend, screenshotSettingsSet } from "../../../platform/screenshot";
import { HOTKEY_NONE, SCREENSHOT_I18N, type HotkeyModifier } from "./constants";
import { captureHotkey, formatHotkey, formatPendingHotkey } from "./hotkeyFormat";
import { dismissHotkeyProblem } from "./screenshotNotices";
import { useScreenshotStore } from "./screenshotStore";

type RecorderError = { kind: "conflict" | "invalid" | "failed"; hotkey: string };

const ERROR_KIND: Record<string, RecorderError["kind"]> = {
  [ERROR_CODE.SCREENSHOT_HOTKEY_CONFLICT]: "conflict",
  [ERROR_CODE.SCREENSHOT_HOTKEY_INVALID]: "invalid",
};
const ERROR_TEXT_KEY: Record<RecorderError["kind"], string> = {
  conflict: SCREENSHOT_I18N.HOTKEY_CONFLICT,
  invalid: SCREENSHOT_I18N.HOTKEY_INVALID,
  failed: SCREENSHOT_I18N.HOTKEY_FAILED,
};

const BOX_CLASS =
  "min-w-[7.5rem] rounded-chat-control border px-2 py-1 text-caption font-medium transition-colors focus-visible:outline-none";
const BOX_IDLE_CLASS = "border-line bg-chat-inset text-fg hover:border-line-strong";
const BOX_RECORDING_CLASS = "border-brand bg-surface text-fg";
const BOX_ERROR_CLASS = "border-danger bg-surface text-fg";

function suspend(suspended: boolean): void {
  void screenshotHotkeySuspend(suspended).catch((error: unknown) => {
    logger.warn("[screenshot] hotkey suspend failed", { suspended, error: String(error) });
  });
}

export function HotkeyRecorder() {
  const { t } = useTranslation("chat");
  const hotkey = useScreenshotStore((s) => s.settings?.hotkey ?? HOTKEY_NONE);
  const setSettings = useScreenshotStore((s) => s.setSettings);
  const [recording, setRecording] = useState(false);
  const [pending, setPending] = useState<HotkeyModifier[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<RecorderError | null>(null);
  const recordingRef = useRef(false);

  const stop = () => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    setRecording(false);
    setPending(null);
    suspend(false);
  };

  useEffect(
    () => () => {
      if (recordingRef.current) suspend(false);
    },
    [],
  );

  const start = () => {
    if (recordingRef.current || saving) return;
    recordingRef.current = true;
    setRecording(true);
    setError(null);
    suspend(true);
  };

  const save = async (next: string) => {
    setSaving(true);
    try {
      setSettings(await screenshotSettingsSet({ hotkey: next }));
      setError(null);
      dismissHotkeyProblem();
    } catch (err: unknown) {
      const code = CommandError.is(err) ? err.code : "";
      setError({ kind: ERROR_KIND[code] ?? "failed", hotkey: next });
    } finally {
      setSaving(false);
      stop();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    // 录制中的按键一律截下：不让输入框、全局快捷键或系统菜单（Alt）拿到。
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || saving) return;
    const capture = captureHotkey(event);
    switch (capture.kind) {
      case "pending":
        setPending(capture.modifiers);
        return;
      case "cancel":
        stop();
        return;
      case "clear":
        void save(HOTKEY_NONE);
        return;
      case "invalid":
        setPending(null);
        setError({ kind: "invalid", hotkey: "" });
        return;
      case "complete":
        void save(capture.hotkey);
    }
  };

  const shown = recording
    ? pending && pending.length > 0
      ? formatPendingHotkey(pending)
      : t(SCREENSHOT_I18N.HOTKEY_RECORDING)
    : formatHotkey(hotkey) || t(SCREENSHOT_I18N.HOTKEY_NONE);
  const stateClass = error ? BOX_ERROR_CLASS : recording ? BOX_RECORDING_CLASS : BOX_IDLE_CLASS;

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        data-testid="screenshot-hotkey-recorder"
        className={`${BOX_CLASS} ${stateClass}`}
        aria-pressed={recording}
        aria-label={t(SCREENSHOT_I18N.HOTKEY)}
        title={t(SCREENSHOT_I18N.HOTKEY_RECORD_HINT)}
        onClick={start}
        onBlur={stop}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => {
          if (recording) event.preventDefault();
        }}
      >
        {shown}
      </button>
      {error && (
        <span role="alert" className="max-w-[14rem] text-right text-micro text-danger">
          {t(ERROR_TEXT_KEY[error.kind], {
            hotkey: formatHotkey(error.hotkey),
            mod: getModKeyLabel(),
          })}
        </span>
      )}
    </div>
  );
}
