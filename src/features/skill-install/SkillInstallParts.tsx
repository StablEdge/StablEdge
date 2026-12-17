import { useTranslation } from "react-i18next";

export function SourceButton({
  icon,
  title,
  hint,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-start gap-3 rounded-xl bg-surface-active p-3 text-left hover:bg-surface-hover"
    >
      <span className="mt-0.5 text-brand-500">{icon}</span>
      <span>
        <span className="block text-body font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-caption text-fg-muted">{hint}</span>
      </span>
    </button>
  );
}

export function PathBlock({ path }: { path: string }) {
  const { t } = useTranslation("skills");
  return (
    <div className="rounded-lg bg-surface-active p-3">
      <p className="text-caption font-medium text-fg-secondary">{t("install.destination")}</p>
      <p className="mt-1 break-all font-mono text-caption text-fg-muted">{path}</p>
    </div>
  );
}
