import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ArchivedProjectsEntry } from "./ArchivedProjectsEntry";

const openSettings = vi.hoisted(() => vi.fn());

vi.mock("./archiveActions", () => ({ openArchivedProjectsSettings: openSettings }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) => `${key}:${options?.count ?? ""}`,
  }),
}));

describe("「已归档 N 个项目 ›」入口", () => {
  it("N 为 0 时不显示", () => {
    render(<ArchivedProjectsEntry count={0} />);
    expect(screen.queryByTestId("sidebar-archived-entry")).toBeNull();
  });

  it("显示数量，点了跳到设置的项目页", () => {
    render(<ArchivedProjectsEntry count={3} />);
    const entry = screen.getByTestId("sidebar-archived-entry");
    expect(entry.textContent).toContain("sidebar.archivedProjects:3");
    fireEvent.click(entry);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });
});
