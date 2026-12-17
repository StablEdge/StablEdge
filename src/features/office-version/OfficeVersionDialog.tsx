import { useTranslation } from "react-i18next";
import { AppModal, AppModalBody, AppModalHeader } from "../../shared/ui/AppModal";
import { officeVersionLabel } from "../office-save/officeVersionLabel";

export interface OfficeVersionRecord {
  versionId: string;
  path: string;
  actionName: string;
  toolName: string;
  byteSize: number;
  createdAtMs: number;
}

interface OfficeVersionDialogProps {
  records: OfficeVersionRecord[];
  error: string;
  title: string;
  emptyLabel: string;
  cancelLabel: string;
  restoreLabel: string;
  onClose: () => void;
  onRestore: (versionId: string) => void;
}

export function OfficeVersionDialog({
  records,
  error,
  title,
  emptyLabel,
  cancelLabel,
  restoreLabel,
  onClose,
  onRestore,
}: OfficeVersionDialogProps) {
  const { t } = useTranslation("editor");
  return (
    <AppModal variant="compact" onClose={onClose}>
      <AppModalHeader title={title} closeLabel={cancelLabel} />
      <AppModalBody>
        {error ? (
          <p className="text-body text-danger">{error}</p>
        ) : records.length === 0 ? (
          <p className="text-body text-fg-muted">{emptyLabel}</p>
        ) : (
          <div className="max-h-72 space-y-2 overflow-y-auto">
            {records.map((version) => (
              <div
                key={version.versionId}
                className="flex items-center gap-3 rounded-md border border-line p-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body text-fg-secondary">
                    {officeVersionLabel(version, t)}
                  </div>
                  <div className="text-caption text-fg-muted">
                    {new Date(version.createdAtMs).toLocaleString()}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onRestore(version.versionId)}
                  className="rounded-md bg-brand-500 px-2 py-1 text-caption font-medium text-white hover:bg-brand-600"
                >
                  {restoreLabel}
                </button>
              </div>
            ))}
          </div>
        )}
      </AppModalBody>
    </AppModal>
  );
}
