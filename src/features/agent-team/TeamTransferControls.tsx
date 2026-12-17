import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Upload } from "../../shared/ui/icons";
import { logger } from "../../platform/log";
import { useModelStore } from "../../stores/modelStore";
import { TEAM_ICON_SIZE, TEAM_SECONDARY_BUTTON_CLASS } from "./constants";
import { ImportResultDialog } from "./ImportResultDialog";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { pickTransferFile, saveTransferFile } from "./teamTransferFile";
import type { TeamTransferFile } from "./teamTransferFormat";
import { planTeamImport, runTeamImport, type ImportOutcome } from "./teamTransferImport";
import { useTransferErrorText } from "./teamTransferText";

function useDialogText(titleKey: string) {
  const { t } = useTranslation("pages");
  return { title: t(titleKey), filterLabel: t("agentTeam.transfer.fileFilter") };
}

/** 角色编辑器 / 团队详情里的「导出」：生成文件内容、选路径、写盘；失败交给 `onError` 显示。 */
export function TransferExportButton({
  name,
  build,
  disabled = false,
  onError,
}: {
  name: string;
  build: () => TeamTransferFile;
  disabled?: boolean;
  onError: (message: string | null) => void;
}) {
  const { t } = useTranslation("pages");
  const errorText = useTransferErrorText();
  const dialog = useDialogText("agentTeam.transfer.exportTitle");
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    onError(null);
    try {
      await saveTransferFile(build(), name, dialog);
    } catch (error) {
      logger.warn("[agent-team] export failed", error);
      onError(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={() => void run()}
      className={TEAM_SECONDARY_BUTTON_CLASS}
    >
      <Download size={TEAM_ICON_SIZE} />
      {t("agentTeam.common.export")}
    </button>
  );
}

/** 角色页 / 团队页的「导入」：角色文件和团队文件都认，导完弹出结果（改名、缺失能力、失败原因）。 */
export function TransferImportButton() {
  const { t } = useTranslation("pages");
  const errorText = useTransferErrorText();
  const dialog = useDialogText("agentTeam.transfer.importTitle");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<
    { outcome: ImportOutcome; error: null } | { outcome: null; error: string } | null
  >(null);
  const run = async () => {
    setBusy(true);
    try {
      const file = await pickTransferFile(dialog);
      if (!file) return;
      const { policy, roles, teams } = useTeamLibraryStore.getState();
      const modelKeys = useModelStore.getState().models.map((model) => model.key);
      const plan = planTeamImport(file, { policy, roles, teams, modelKeys });
      setResult({ outcome: await runTeamImport(plan), error: null });
    } catch (error) {
      logger.warn("[agent-team] import failed", error);
      setResult({ outcome: null, error: errorText(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => void run()}
        className={TEAM_SECONDARY_BUTTON_CLASS}
      >
        <Upload size={TEAM_ICON_SIZE} />
        {t("agentTeam.roles.import")}
      </button>
      {result && (
        <ImportResultDialog
          outcome={result.outcome}
          error={result.error}
          failureText={result.outcome?.failure ? errorText(result.outcome.failure) : null}
          onClose={() => setResult(null)}
        />
      )}
    </>
  );
}
