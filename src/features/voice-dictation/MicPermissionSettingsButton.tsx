import { ExternalLink } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ERROR_CODE } from "../../platform/errorCodes";
import { isMacOS } from "../../platform/os";
import { openSystemPrivacySettings } from "../../platform/systemPrivacy";

export const MIC_PERMISSION_SETTINGS_TESTID = "voice-dictation-open-mic-settings";

/**
 * 听写因麦克风权限被拒结束时，在错误提示旁给「打开系统设置」（mac 分支专属）：直达
 * 系统设置 › 隐私与安全性 › 麦克风，用户勾选 StablEdge 后回来再点麦克风即可。
 * 其它错误码、非 macOS 不渲染。
 */
export function MicPermissionSettingsButton({ errorCode }: { errorCode: string | null }) {
  const { t } = useTranslation("chat");
  if (!isMacOS() || errorCode !== ERROR_CODE.VOICE_INPUT_PERMISSION_DENIED) return null;
  return (
    <button
      type="button"
      data-testid={MIC_PERMISSION_SETTINGS_TESTID}
      // 不抢输入框焦点。
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void openSystemPrivacySettings("microphone")}
      className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-caption font-medium text-fg transition-colors hover:bg-surface-hover"
    >
      <ExternalLink size={12} />
      {t("voiceInput.openMicSettings")}
    </button>
  );
}
