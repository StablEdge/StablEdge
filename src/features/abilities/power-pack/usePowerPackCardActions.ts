import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  deletePowerPack,
  duplicatePowerPack,
  setPowerPackPinned,
  type PowerPack,
} from "../../../platform/powerPack";
import { PACK_I18N } from "../../chat/power-pack/constants";
import { removePowerPack, replacePowerPack } from "../../chat/power-pack/powerPackStore";
import { packErrorText } from "./packErrors";
import { duplicatePackName } from "./packRules";
import type { PackCardAction } from "./PowerPackCard";

export type PackDialog =
  | { kind: "edit"; pack: PowerPack | null }
  | { kind: "export"; pack: PowerPack }
  | { kind: "delete"; pack: PowerPack }
  | { kind: "import" };

export interface PowerPackCardActions {
  dialog: PackDialog | null;
  openDialog: (dialog: PackDialog) => void;
  closeDialog: () => void;
  /** 正在置顶 / 复制 / 删除的那张卡。 */
  busyId: string | null;
  error: string | null;
  onAction: (pack: PowerPack, action: PackCardAction) => void;
  togglePin: (pack: PowerPack) => void;
  confirmDelete: (pack: PowerPack) => void;
}

/**
 * 能力合集卡片的动作与弹窗状态：「能力合集」页签和「已装载 › 全部」共用一套，
 * 两处点卡片都就地打开编辑弹窗，⋯ 里的置顶 / 复制 / 导出 / 删除口径一致。
 */
export function usePowerPackCardActions(): PowerPackCardActions {
  const { t } = useTranslation("skills");
  const [dialog, setDialog] = useState<PackDialog | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (pack: PowerPack, task: () => Promise<void>) => {
    setBusyId(pack.packId);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(packErrorText(t, err));
    } finally {
      setBusyId(null);
    }
  };

  const onAction = (pack: PowerPack, action: PackCardAction) => {
    if (action === "edit") setDialog({ kind: "edit", pack });
    else if (action === "export") setDialog({ kind: "export", pack });
    else if (action === "delete") setDialog({ kind: "delete", pack });
    else {
      const name = duplicatePackName(pack.name, t(`${PACK_I18N}duplicateSuffix`));
      void run(pack, async () => replacePowerPack(await duplicatePowerPack(pack.packId, name)));
    }
  };

  const togglePin = (pack: PowerPack) =>
    void run(pack, async () =>
      replacePowerPack(await setPowerPackPinned(pack.packId, !pack.pinned)),
    );

  const confirmDelete = (pack: PowerPack) =>
    void run(pack, async () => {
      await deletePowerPack(pack.packId);
      removePowerPack(pack.packId);
      setDialog(null);
    });

  return {
    dialog,
    openDialog: setDialog,
    closeDialog: () => setDialog(null),
    busyId,
    error,
    onAction,
    togglePin,
    confirmDelete,
  };
}
