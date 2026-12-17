/**
 * 一级页面「团队」：办公室 / 团队 / 角色三个子页。
 *
 * 角色先于团队存在：团队的负责人和成员都只能从角色库里选。角色库、团队与办公室对话的归属
 * 存在宿主 `team.db`；还没有办公室对话时办公室页显示示例。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { logger } from "../../platform/log";
import { DENSITY_FIXED_CLASS } from "../../shared/theme/constants";
import { PageHeader } from "../../shared/ui/PageHeader";
import { LIBRARY_STATUS, TEAM_SUBPAGE, TEAM_SUBPAGES } from "./constants";
import { createOffice, loadOffices, useOfficeStore } from "./officeStore";
import { OfficeView } from "./OfficeView";
import { RoleLibraryView } from "./RoleLibraryView";
import { hasSeenTeamIntro, markTeamIntroSeen } from "./teamIntroLayout";
import { TeamIntro } from "./TeamIntro";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { TeamLibraryView } from "./TeamLibraryView";
import type { TeamSubpage } from "./types";

export function AgentTeamPage() {
  const { t } = useTranslation("pages");
  const [subpage, setSubpageState] = useState<TeamSubpage>(TEAM_SUBPAGE.CONVERSATIONS);
  const [officeId, setOfficeId] = useState<string | null>(null);
  const [introOpen, setIntroOpen] = useState(() => !hasSeenTeamIntro());
  const showingSamples = useOfficeStore((state) => state.offices.length === 0);
  const officeStatus = useOfficeStore((state) => state.status);

  useEffect(() => {
    if (officeStatus === LIBRARY_STATUS.IDLE) void loadOffices();
  }, [officeStatus]);

  /** 开场只放一次：点「开始体验」或切到任一子页都算看过。 */
  const closeIntro = () => {
    markTeamIntroSeen();
    setIntroOpen(false);
  };
  const setSubpage = (id: TeamSubpage) => {
    if (introOpen) closeIntro();
    setSubpageState(id);
  };

  /** 进团队的办公室：有就打开最近的一间，没有就新开一间；新开失败时留在办公室页看提示。 */
  const openOffice = async (teamId: string) => {
    const team = useTeamLibraryStore.getState().teams.find((item) => item.id === teamId);
    if (!team) return;
    setSubpage(TEAM_SUBPAGE.CONVERSATIONS);
    const existing = useOfficeStore.getState().offices.find((item) => item.teamId === teamId);
    try {
      setOfficeId(
        existing?.threadId ?? (await createOffice(team, t("agentTeam.conv.untitled"), null)),
      );
    } catch (error) {
      logger.warn("open office failed:", error);
    }
  };

  return (
    <div className="sd-system-ui flex min-h-0 flex-1 flex-col text-fg">
      <PageHeader
        title={
          BUILD_CAPS.ACCOUNT_LOGIN ? t("agentTeam.title") : t("nav.agentTeam", { ns: "shell" })
        }
        description={t("agentTeam.subtitle")}
        badge={
          subpage === TEAM_SUBPAGE.CONVERSATIONS && showingSamples
            ? t("agentTeam.mockBadge")
            : undefined
        }
        tabs={{
          items: TEAM_SUBPAGES.map((id) => ({ id, label: t(`agentTeam.tab.${id}`) })),
          value: subpage,
          onChange: setSubpage,
        }}
      />
      {introOpen && (
        // 开场是按像素排的蜂窝画布，密度钉回 1；包一层只为挂类名，版面和直接放一样。
        <div className={`${DENSITY_FIXED_CLASS} flex min-h-0 flex-1 flex-col`}>
          <TeamIntro onStart={closeIntro} />
        </div>
      )}
      {!introOpen && subpage === TEAM_SUBPAGE.CONVERSATIONS && (
        <OfficeView selectedId={officeId} onSelect={setOfficeId} />
      )}
      {!introOpen && subpage === TEAM_SUBPAGE.TEAMS && (
        <TeamLibraryView
          onGoRoles={() => setSubpage(TEAM_SUBPAGE.ROLES)}
          onOpenOffice={(teamId) => void openOffice(teamId)}
        />
      )}
      {!introOpen && subpage === TEAM_SUBPAGE.ROLES && <RoleLibraryView />}
    </div>
  );
}
