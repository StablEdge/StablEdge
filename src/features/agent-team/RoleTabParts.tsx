/** 角色编辑器里记忆、经验、资料几个页签共用的小块：搜索栏、删除确认、空状态。 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "../../shared/ui/icons";
import { FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import {
  TEAM_DANGER_BUTTON_CLASS,
  TEAM_MICRO_ICON_SIZE,
  TEAM_SECONDARY_BUTTON_CLASS,
} from "./constants";

export function TabSearchBar({
  value,
  onChange,
  label,
  count,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  count: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <label className="relative min-w-0 flex-1">
        <Search
          size={TEAM_MICRO_ICON_SIZE}
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle"
        />
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={label}
          aria-label={label}
          className={`${FIELD_TEXT_INPUT_CLASS} pl-8`}
        />
      </label>
      <span className="shrink-0 text-caption text-fg-muted">{count}</span>
      {children}
    </div>
  );
}

export function DeleteConfirm({
  text,
  onCancel,
  onConfirm,
}: {
  text: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("pages");
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg bg-danger-soft px-3 py-1.5 text-caption text-danger">
      <span className="min-w-0 flex-1">{text}</span>
      <button type="button" onClick={onCancel} className={TEAM_SECONDARY_BUTTON_CLASS}>
        {t("agentTeam.common.cancel")}
      </button>
      <button type="button" onClick={onConfirm} className={TEAM_DANGER_BUTTON_CLASS}>
        {t("agentTeam.common.delete")}
      </button>
    </div>
  );
}

export function TabEmpty({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="py-16 text-center">
      <p className="text-body font-medium text-fg-muted">{title}</p>
      <p className="mt-1 text-caption text-fg-subtle">{hint}</p>
    </div>
  );
}
