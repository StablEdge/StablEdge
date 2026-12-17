import { useState } from "react";
import { Focus } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";

/** 开始前的确认：说明纯色壁纸，并允许这一次不换。 */
export function FocusStartModal({
  onConfirm,
  onCancel,
}: {
  onConfirm: (solidWallpaper: boolean) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("chat");
  const [solid, setSolid] = useState(true);

  return (
    <AppModal variant="compact" onClose={onCancel}>
      <AppModalHeader
        title={t("focus.start.title")}
        icon={<Focus size={16} className="text-brand-500" />}
        closeLabel={t("focus.start.cancel")}
      />
      <AppModalBody>
        <p className="text-body text-fg-secondary">{t("focus.start.message")}</p>
        <label className="mt-3 flex cursor-pointer items-center gap-2 text-body text-fg">
          <input
            type="checkbox"
            checked={solid}
            onChange={(e) => setSolid(e.target.checked)}
            className="h-4 w-4 accent-brand-500"
          />
          {t("focus.start.solid")}
        </label>
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("focus.start.cancel")}
        </button>
        <button
          type="button"
          onClick={() => onConfirm(solid)}
          className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-opacity hover:opacity-90"
        >
          {t("focus.start.confirm")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
