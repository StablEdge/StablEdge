import { useMemo } from "react";
import { useTeamLibraryStore } from "./teamLibraryStore";
import type { Team, TeamRole } from "./types";

export interface TeamDirectory {
  roles: TeamRole[];
  teams: Team[];
  roleById: Map<string, TeamRole>;
}

/** 办公室要认得的所有角色与团队，都来自角色库。 */
export function useTeamDirectory(): TeamDirectory {
  const roles = useTeamLibraryStore((state) => state.roles);
  const teams = useTeamLibraryStore((state) => state.teams);
  return useMemo(
    () => ({ roles, teams, roleById: new Map(roles.map((role) => [role.id, role])) }),
    [roles, teams],
  );
}
