// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { reportWorkerId } from "./useArtifactCard";

const REPORT = {
  fileName: "toolu_01.md",
  storedPath: "C:/conv/t1/subagent-reports/toolu_01.md",
  fileSize: 1,
  source: "subagent_report",
  threadId: "t1",
};

describe("reportWorkerId", () => {
  it("从调研报告文件名还原 worker_id", () => {
    expect(reportWorkerId(REPORT)).toBe("toolu_01");
  });

  it("不是调研报告、没有对话或文件名不对时不给入口", () => {
    expect(reportWorkerId({ ...REPORT, source: "generated" })).toBeNull();
    expect(reportWorkerId({ ...REPORT, threadId: undefined })).toBeNull();
    expect(reportWorkerId({ ...REPORT, fileName: "toolu_01.txt" })).toBeNull();
    expect(reportWorkerId({ ...REPORT, fileName: ".md" })).toBeNull();
  });
});
