import { ShieldCheck } from "../../shared/ui/icons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { isMacOS } from "../../platform/os";
import {
  getSystemPrivacyStatus,
  needsSystemPrivacy,
  onLocalModeGranted,
} from "../../platform/systemPrivacy";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { SYSTEM_PRIVACY_TESTID } from "./constants";
import { SystemPrivacyPanel } from "./SystemPrivacyPanel";
import { useSystemPrivacy } from "./useSystemPrivacy";
import { DISPLAY_NAME } from "../../platform/buildFlavor";

/**
 * 授予「本电脑模式」后，macOS 上若辅助功能 / 屏幕录制还没授权，接着引导系统授权。
 *
 * 不挂在主窗口专属位置：授予动作可能发生在任何工作区窗口，信号只在发生授予的
 * 那个窗口的 JS 上下文里广播，弹窗也就只出现在用户正在操作的窗口。
 */
export function SystemPrivacyPrompt() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!isMacOS()) return;
    return onLocalModeGranted(() => {
      void getSystemPrivacyStatus().then((status) => {
        if (needsSystemPrivacy(status)) setOpen(true);
      });
    });
  }, []);

  if (!open) return null;
  return <SystemPrivacyModal onClose={() => setOpen(false)} />;
}

function SystemPrivacyModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("settings");
  const controller = useSystemPrivacy();
  const allGranted = controller.status ? !needsSystemPrivacy(controller.status) : false;

  return (
    <AppModal variant="form" onClose={onClose}>
      <div data-testid={SYSTEM_PRIVACY_TESTID.MODAL}>
        <AppModalHeader
          title={t("system.privacy.modal.title")}
          description={t("system.privacy.modal.desc", { brand: DISPLAY_NAME })}
          icon={<ShieldCheck size={20} className="text-brand-500" />}
          closeLabel={t("system.privacy.modal.close")}
        />
        <AppModalBody>
          <SystemPrivacyPanel controller={controller} />
        </AppModalBody>
        <AppModalFooter>
          <button
            type="button"
            onClick={onClose}
            data-testid={SYSTEM_PRIVACY_TESTID.DISMISS}
            className="rounded-xl bg-surface-active px-5 py-2.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {t(allGranted ? "system.privacy.modal.done" : "system.privacy.modal.later")}
          </button>
        </AppModalFooter>
      </div>
    </AppModal>
  );
}
