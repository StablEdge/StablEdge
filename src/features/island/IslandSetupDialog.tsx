import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen } from "../../shared/ui/icons";
import { ModalShell } from "../../shared/ui/ModalShell";
import { logger } from "../../platform/log";
import { chooseIslandWorkspace, enterIsland } from "./islandController";
import { useIslandStore } from "./islandStore";

/**
 * 首次进岛（或岛工作目录失效）时的目录选择。
 *
 * 岛有自己的工作目录：agent 在岛里做的事（下载、整理、写文件）落在这里，与主工作区互不
 * 打扰。选好即登记为项目并写偏好，然后继续进岛。以后可在设置页「岛」分区更换。
 */
export function IslandSetupDialog() {
  const { t } = useTranslation("shell");
  const open = useIslandStore((s) => s.setupOpen);
  const setOpen = useIslandStore((s) => s.setSetupOpen);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const close = () => {
    if (!busy) setOpen(false);
  };

  const pick = async () => {
    setBusy(true);
    try {
      const chosen = await chooseIslandWorkspace(t("island.setup.pickTitle"));
      if (!chosen) return;
      setOpen(false);
      await enterIsland();
    } catch (e) {
      logger.error("island setup failed:", e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title={t("island.setup.title")}
      onClose={close}
      footer={
        <>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
          >
            {t("island.setup.cancel")}
          </button>
          <button
            type="button"
            onClick={() => void pick()}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-body font-medium text-on-accent transition-colors hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FolderOpen size={16} />
            {t("island.setup.pick")}
          </button>
        </>
      }
    >
      <p className="text-body text-fg-muted">{t("island.setup.desc")}</p>
    </ModalShell>
  );
}
