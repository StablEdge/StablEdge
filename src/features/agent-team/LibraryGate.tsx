import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { LIBRARY_STATUS, TEAM_SECONDARY_BUTTON_CLASS } from "./constants";
import { hydrateTeamLibrary } from "./teamLibraryPersistence";
import { useTeamLibraryStore } from "./teamLibraryStore";

/** 角色库与团队从宿主读进来之前不显示内容；读失败给出重试。 */
export function LibraryGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation("pages");
  const status = useTeamLibraryStore((state) => state.status);

  useEffect(() => {
    if (status === LIBRARY_STATUS.IDLE) void hydrateTeamLibrary();
  }, [status]);

  if (status === LIBRARY_STATUS.READY) return <>{children}</>;
  if (status === LIBRARY_STATUS.FAILED) {
    return (
      <div className="px-8 py-6">
        <InlineAlert
          tone="danger"
          actions={
            <button
              type="button"
              onClick={() => void hydrateTeamLibrary()}
              className={TEAM_SECONDARY_BUTTON_CLASS}
            >
              {t("agentTeam.library.retry")}
            </button>
          }
        >
          {t("agentTeam.library.failed")}
        </InlineAlert>
      </div>
    );
  }
  return (
    <p className="px-8 py-6 text-caption text-fg-muted" role="status">
      {t("agentTeam.library.loading")}
    </p>
  );
}
