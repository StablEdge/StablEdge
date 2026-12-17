import type { OfficeVersionRecord } from "../../../generated/commands";
import { formatDate, getLocale } from "../../../i18n";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../../shared/ui/overlay";
import { officeVersionLabel } from "../../../features/office-save/officeVersionLabel";

interface OfficeVersionDropdownProps {
  open: boolean;
  loading: boolean;
  records: OfficeVersionRecord[];
  error: string;
  onToggle: () => void;
  onRestore: (record: OfficeVersionRecord) => void;
}

export function OfficeVersionDropdown({
  open,
  loading,
  records,
  error,
  onToggle,
  onRestore,
}: OfficeVersionDropdownProps) {
  const { t } = useTranslation("editor");
  const locale = getLocale();
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen !== open) onToggle();
  };

  return (
    <div className="relative shrink-0">
      <DropdownShell
        open={open}
        onOpenChange={handleOpenChange}
        placement="top-end"
        role="menu"
        offset={4}
        className="flex w-80 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-xl"
        style={{ maxHeight: "min(18rem, var(--overlay-available-height))" }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            disabled={loading}
            className="rounded-md border border-line bg-surface px-2 py-0.5 text-micro font-medium text-fg-secondary hover:bg-surface-hover disabled:opacity-40"
          >
            {loading ? t("office.version.processing") : t("office.version.refresh")}
          </button>
        )}
      >
        <div className="border-b border-line px-3 py-2 text-caption font-medium text-fg-secondary">
          {t("office.version.title")}
        </div>
        {error ? (
          <div className="px-3 py-2 text-caption text-danger">{error}</div>
        ) : records.length === 0 ? (
          <div className="px-3 py-2 text-caption text-fg-muted">{t("office.version.empty")}</div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {records.map((version) => (
              <div
                key={version.versionId}
                className="flex items-center gap-2 px-3 py-2 hover:bg-surface-hover"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-caption text-fg-secondary">
                    {officeVersionLabel(version, t)}
                  </div>
                  <div className="text-micro tabular-nums text-fg-muted">
                    {formatDate(new Date(version.createdAtMs), locale)} · {version.byteSize} bytes
                  </div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => onRestore(version)}
                  className="shrink-0 rounded-md bg-brand-500 px-2 py-1 text-micro font-medium text-white hover:bg-brand-600"
                >
                  {t("office.version.restore")}
                </button>
              </div>
            ))}
          </div>
        )}
      </DropdownShell>
    </div>
  );
}
