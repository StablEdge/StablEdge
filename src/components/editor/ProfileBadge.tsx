import { useTranslation } from "react-i18next";
import { profileDefinition } from "./profileConfig";

export function ProfileBadge({ profileId }: { profileId: string }) {
  const { t } = useTranslation("editor");
  const fallback = profileDefinition(profileId)?.label ?? profileId;
  const label = t(`profile.${profileId}`, { defaultValue: fallback });
  return (
    <div className="inline-flex max-w-full min-w-0 items-center rounded-full border border-line bg-surface-elevated px-3 py-1.5 text-micro text-fg-muted">
      {/* 极窄容器（分栏被挤扁）时整段一起省略号截断，而不是像 nowrap 那样把
          容器撑爆、和上方标题挤在一起看不清（见 EditorHomeTab 头部换行注释）。 */}
      <span className="truncate">
        {t("home.profileLocked", { label })}
        <span className="mx-1 text-fg-subtle">·</span>
        {t("home.profileLockedHint")}
      </span>
    </div>
  );
}
