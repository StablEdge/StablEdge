import { FolderTree } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";

export function EmptyState({ label }: { label: string }) {
  const { t } = useTranslation("kb");
  return (
    <div className="flex flex-col items-center justify-center h-full text-fg-subtle space-y-2">
      <FolderTree size={40} strokeWidth={1.5} />
      <p className="text-body">{label}</p>
      <p className="text-caption">{t("empty.hint")}</p>
    </div>
  );
}
