import { beforeEach, describe, expect, it, vi } from "vitest";

const refreshOffices = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const refreshTeamLibrary = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("./officeStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./officeStore")>()),
  refreshOffices,
}));
vi.mock("./teamLibraryPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./teamLibraryPersistence")>()),
  refreshTeamLibrary,
}));

import { TEAM_CHANGED_KIND } from "../../platform/teamEvents";
import { LIBRARY_STATUS } from "./constants";
import { useOfficeStore } from "./officeStore";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { refreshTeamData } from "./useTeamChangedSync";

describe("team_changed 静默重读", () => {
  beforeEach(() => {
    refreshOffices.mockClear();
    refreshTeamLibrary.mockClear();
    useOfficeStore.setState({ status: LIBRARY_STATUS.READY });
    useTeamLibraryStore.setState({ status: LIBRARY_STATUS.READY });
  });

  it("按 kind 只重读受影响的列表", async () => {
    await refreshTeamData(TEAM_CHANGED_KIND.OFFICE);
    expect(refreshOffices).toHaveBeenCalledTimes(1);
    expect(refreshTeamLibrary).not.toHaveBeenCalled();

    await refreshTeamData(TEAM_CHANGED_KIND.ROLE);
    expect(refreshOffices).toHaveBeenCalledTimes(1);
    expect(refreshTeamLibrary).toHaveBeenCalledTimes(1);

    await refreshTeamData(TEAM_CHANGED_KIND.TEAM);
    expect(refreshOffices).toHaveBeenCalledTimes(2);
    expect(refreshTeamLibrary).toHaveBeenCalledTimes(2);

    await refreshTeamData(TEAM_CHANGED_KIND.ROLE_MEMORY);
    expect(refreshOffices).toHaveBeenCalledTimes(2);
    expect(refreshTeamLibrary).toHaveBeenCalledTimes(2);
  });

  it("还没读过的列表不动，留给首读", async () => {
    useOfficeStore.setState({ status: LIBRARY_STATUS.IDLE });
    useTeamLibraryStore.setState({ status: LIBRARY_STATUS.LOADING });
    await refreshTeamData(TEAM_CHANGED_KIND.TEAM);
    expect(refreshOffices).not.toHaveBeenCalled();
    expect(refreshTeamLibrary).not.toHaveBeenCalled();
  });
});
