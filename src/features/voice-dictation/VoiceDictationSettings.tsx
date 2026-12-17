import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  SettingsActionButton,
  SettingsSection,
  SettingsSelectRow,
  SettingsToggleRow,
  type SettingsOption,
} from "../settings/ui/SettingsRows";
import {
  PREF_KEY_VOICE_DICTATION,
  PREF_KEY_VOICE_PAUSE_MS,
  VOICE_DICTATION_PREF_OFF,
  VOICE_DICTATION_PREF_ON,
} from "./constants";
import { pauseOptionValues, useDictationPauseMs, useDictationPref } from "./useComposerDictation";
import { useVoiceCapability, type VoiceAsrUnavailableReason } from "./voiceCapabilityStore";

/** 不可用原因 → `settings` 命名空间文案键。 */
export const VOICE_REASON_KEY: Record<VoiceAsrUnavailableReason, string> = {
  disabled: "voice.reason.disabled",
  enterprise_identity_required: "voice.reason.enterpriseIdentityRequired",
  no_models: "voice.reason.noModels",
  upstream_unavailable: "voice.reason.upstreamUnavailable",
  not_signed_in: "voice.reason.notSignedIn",
  unreachable: "voice.reason.unreachable",
  other: "voice.reason.other",
};

const MS_PER_SECOND = 1_000;

/**
 * 设置 › 通用 › 对话 ›「语音」：听写开关、断句停顿和不可用原因（可以重新检查）。
 * 开关关掉后输入框不再显示麦克风；服务端不可用时开关仍可拨，原因写在下方。
 */
export function VoiceDictationSettings() {
  const { t } = useTranslation("settings");
  const setPref = useUiPreferences((s) => s.set);
  const enabled = useDictationPref();
  const pauseMs = useDictationPauseMs();
  const pauseOptions: Array<SettingsOption<string>> = pauseOptionValues().map((value) => ({
    value,
    label: t("voice.pause.option", { seconds: Number(value) / MS_PER_SECOND }),
  }));
  const capability = useVoiceCapability((s) => s.capability);
  const loading = useVoiceCapability((s) => s.loading);
  const load = useVoiceCapability((s) => s.load);

  useEffect(() => {
    void load();
  }, [load]);

  const unavailable = capability && !capability.available;
  const reason = unavailable ? t(VOICE_REASON_KEY[capability.reason ?? "other"]) : null;

  return (
    <SettingsSection title={t("voice.title")}>
      <SettingsToggleRow
        title={t("voice.dictation.title")}
        description={t("voice.dictation.desc")}
        checked={enabled}
        onChange={(next) =>
          setPref(
            PREF_KEY_VOICE_DICTATION,
            next ? VOICE_DICTATION_PREF_ON : VOICE_DICTATION_PREF_OFF,
          )
        }
      />
      <SettingsSelectRow
        title={t("voice.pause.title")}
        description={t("voice.pause.desc")}
        value={String(pauseMs)}
        options={pauseOptions}
        onChange={(value) => setPref(PREF_KEY_VOICE_PAUSE_MS, value)}
        disabled={!enabled}
        ariaLabel={t("voice.pause.title")}
      />
      {reason && (
        <div
          data-testid="voice-dictation-unavailable"
          className="flex items-center justify-between gap-3 px-1 py-2 text-caption text-fg-muted"
        >
          <span className="min-w-0">{t("voice.unavailable", { reason })}</span>
          <SettingsActionButton inline disabled={loading} onClick={() => void load(true)}>
            {t("voice.recheck")}
          </SettingsActionButton>
        </div>
      )}
    </SettingsSection>
  );
}
