import { useState } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalHeader } from "../../../shared/ui/AppModal";
import { SETTINGS_LINK_BUTTON_CLASS } from "./settingsStyles";

/**
 * 说明里的「了解更多」（X9）：行说明只留一句话，细节收进居中弹窗。
 * 放在说明文字后面，链接档主色。
 */
export function SettingsLearnMore({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation("settings");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`${SETTINGS_LINK_BUTTON_CLASS} ml-1 align-baseline`}
      >
        {t("page.learnMore")}
      </button>
      {open && (
        <AppModal variant="compact" onClose={() => setOpen(false)}>
          <AppModalHeader title={title} closeLabel={t("page.close")} />
          <AppModalBody>
            <div className="space-y-2 text-body text-fg-secondary">{children}</div>
          </AppModalBody>
        </AppModal>
      )}
    </>
  );
}

/**
 * 一行说明 + 了解更多（12-01 设置页约定）：`text` 是常驻的一句话，`detail` 是收进弹窗的原长说明，
 * 弹窗标题用行标题 `title`。直接传给行组件的 `description` / `hint`。
 */
export function SettingsDescMore({
  text,
  title,
  detail,
}: {
  text: ReactNode;
  title: string;
  detail: ReactNode;
}) {
  return (
    <>
      {text}
      <SettingsLearnMore title={title}>{detail}</SettingsLearnMore>
    </>
  );
}
