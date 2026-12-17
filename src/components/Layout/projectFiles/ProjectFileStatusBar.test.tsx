// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DIR_STATS_LOWER_BOUND_PREFIX } from "../../../features/project-files/dir-stats/constants";
import type { DirStatsState } from "../../../features/project-files/dir-stats/useDirStats";
import { ProjectFileStatusBar } from "./ProjectFileStatusBar";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const dirStats = vi.hoisted(() => ({
  state: { stats: null, loading: false } as DirStatsState,
}));
vi.mock("../../../features/project-files/dir-stats/useDirStats", () => ({
  useDirStats: () => dirStats.state,
}));

describe("ProjectFileStatusBar", () => {
  it("统计被截断时文件数和体积前都加下限符号", () => {
    dirStats.state = {
      stats: { fileCount: 5, totalBytes: 9, truncated: true },
      loading: false,
    };
    const { container } = render(<ProjectFileStatusBar rootPath="D:/proj" />);
    const text = container.textContent ?? "";
    expect(text).toContain(`${DIR_STATS_LOWER_BOUND_PREFIX}5 files.status.filesUnit`);
    expect(text).toContain(`${DIR_STATS_LOWER_BOUND_PREFIX}9 B`);
  });

  it("统计完整时不显示下限符号", () => {
    dirStats.state = {
      stats: { fileCount: 5, totalBytes: 9, truncated: false },
      loading: false,
    };
    const { container } = render(<ProjectFileStatusBar rootPath="D:/proj" />);
    const text = container.textContent ?? "";
    expect(text).toContain("5 files.status.filesUnit");
    expect(text).not.toContain(DIR_STATS_LOWER_BOUND_PREFIX);
  });
});
