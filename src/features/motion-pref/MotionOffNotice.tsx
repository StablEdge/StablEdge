import { useEffect, useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MOTION_PREF_ALWAYS, MOTION_PREF_SYSTEM } from "../../shared/theme/motionPreference";
import { Sparkles } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useSystemReducedMotion } from "../../shared/ui/motion/prefersReducedMotion";
import { useThemeStore } from "../../stores/themeStore";
import { useMotionOffNoticeOwner } from "./motionOffNoticeStore";

/**
 * 输入框上方一句：系统关了动画，应用内动效随之停用（Q-286-4）。
 *
 * 只在「动效：跟随系统」且系统当前关了动画时出现；系统恢复动画就自动消失。
 * 一次性提示：点「始终开启动效」或关闭后记进 themeStore（持久化），以后不再弹，
 * 想开随时可以去设置 › 通用 › 动效。分栏时全窗口只出一条（见 motionOffNoticeStore）。
 */
export function MotionOffNotice({
  dismissButton,
}: {
  dismissButton: (onClick: () => void) => ReactNode;
}) {
  const { t } = useTranslation("chat");
  const id = useId();
  const preference = useThemeStore((s) => s.motionPreference);
  const dismissed = useThemeStore((s) => s.motionOffNoticeDismissed);
  const setMotionPreference = useThemeStore((s) => s.setMotionPreference);
  const dismiss = useThemeStore((s) => s.dismissMotionOffNotice);
  const systemReduced = useSystemReducedMotion();
  const owner = useMotionOffNoticeOwner((s) => s.owner);
  const claim = useMotionOffNoticeOwner((s) => s.claim);
  const release = useMotionOffNoticeOwner((s) => s.release);
  const eligible = preference === MOTION_PREF_SYSTEM && systemReduced && !dismissed;

  useEffect(() => {
    if (!eligible) {
      release(id);
      return;
    }
    if (owner === null) claim(id);
  }, [eligible, owner, id, claim, release]);
  useEffect(() => () => release(id), [id, release]);

  if (!eligible || owner !== id) return null;
  const enable = () => {
    setMotionPreference(MOTION_PREF_ALWAYS);
    dismiss();
  };
  return (
    <InlineAlert
      tone="neutral"
      role="status"
      data-testid="motion-off-notice"
      icon={<Sparkles size={14} aria-hidden />}
      className="w-full text-body"
      actions={
        <>
          <button
            type="button"
            className="whitespace-nowrap text-body text-info hover:underline"
            onClick={enable}
          >
            {t("motionOff.enable")}
          </button>
          {dismissButton(dismiss)}
        </>
      }
    >
      {t("motionOff.text")}
    </InlineAlert>
  );
}
