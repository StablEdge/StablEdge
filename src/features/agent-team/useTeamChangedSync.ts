/**
 * 终端改了办公室、团队或角色（宿主 `team_changed`，docs/events.md §2.68）时，团队页已经读过的
 * 列表静默重读。图形版自己的写命令不发这个事件，不会和就地更新撞车。
 *
 * 挂在主界面的跨窗口同步里（`useWindowThreadOwners`），不随团队页卸载，离开团队页期间的变化
 * 也不会漏。还没读过的列表不动，照常由 `LibraryGate` / `loadOffices` 首读；角色记忆、经验、
 * 资料由各自的标签页打开时现读，这里不管。
 */
import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { TEAM_CHANGED_KIND, type TeamChangedKind } from "../../platform/teamEvents";
import { LIBRARY_STATUS } from "./constants";
import { refreshOffices, useOfficeStore } from "./officeStore";
import { refreshTeamLibrary } from "./teamLibraryPersistence";
import { useTeamLibraryStore } from "./teamLibraryStore";

/** 哪些 `kind` 要重读办公室列表（办公室列表里带团队名）。 */
const OFFICE_KINDS: ReadonlySet<TeamChangedKind> = new Set([
  TEAM_CHANGED_KIND.OFFICE,
  TEAM_CHANGED_KIND.TEAM,
]);
/** 哪些 `kind` 要重读角色库与团队。 */
const LIBRARY_KINDS: ReadonlySet<TeamChangedKind> = new Set([
  TEAM_CHANGED_KIND.TEAM,
  TEAM_CHANGED_KIND.ROLE,
]);

/** 按变化种类重读已经读过的列表。 */
export async function refreshTeamData(kind: TeamChangedKind): Promise<void> {
  const jobs: Promise<void>[] = [];
  if (OFFICE_KINDS.has(kind) && useOfficeStore.getState().status === LIBRARY_STATUS.READY) {
    jobs.push(refreshOffices());
  }
  if (LIBRARY_KINDS.has(kind) && useTeamLibraryStore.getState().status === LIBRARY_STATUS.READY) {
    jobs.push(refreshTeamLibrary());
  }
  await Promise.all(jobs);
}

export function useTeamChangedSync(): void {
  useEffect(() => {
    const off = listenHostEvent(EVENT.HOST.TEAM_CHANGED, (event) => {
      void refreshTeamData(event.payload.kind);
    });
    return () => {
      void off.then((unlisten) => unlisten());
    };
  }, []);
}
