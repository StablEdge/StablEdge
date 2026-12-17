import { describe, expect, it } from "vitest";
import type { SkillInstallPreview } from "../../platform/skillInstall";
import {
  bundleOptionAvailable,
  candidateFileCount,
  candidateWillUpdate,
  collectRisks,
  collectSelectedRisks,
  defaultBundleName,
  findSelectedCandidate,
  initialSelection,
  requiredHighRiskIds,
  requiredHighRiskIdsFor,
  selectedFileCount,
  selectedFiles,
  urlSourceType,
} from "./skillInstallModel";

function makePreview(): SkillInstallPreview {
  return {
    preview_token: "token-a",
    expires_at: 0,
    source_type: "local_directory",
    source_hash: "hash-src",
    source_trust: "local",
    install_root: "C:/skills",
    risks: [{ code: "SOURCE_HIGH", level: "high", message: "source high" }],
    candidates: [
      {
        candidate_id: "c1",
        relative_path: "one",
        candidate_hash: "h1",
        metadata: { name: "one" },
        files: [{ path: "SKILL.md", size: 10, sha256: "s1" }],
        risks: [
          { code: "C1_HIGH", level: "high", message: "c1 high" },
          { code: "C1_WARN", level: "warning", message: "c1 warn" },
        ],
      },
      {
        candidate_id: "c2",
        relative_path: "two",
        candidate_hash: "h2",
        metadata: { name: "two" },
        files: [{ path: "SKILL.md", size: 20, sha256: "s2" }],
        risks: [],
      },
      {
        candidate_id: "c3",
        relative_path: "three",
        candidate_hash: "h3",
        metadata: { name: "three" },
        files: [],
        risks: [{ code: "C1_HIGH", level: "high", message: "c1 high" }],
      },
    ],
  } as unknown as SkillInstallPreview;
}

describe("skillInstallModel", () => {
  it("按 id 找到选中候选，找不到返回 undefined", () => {
    const preview = makePreview();
    expect(findSelectedCandidate(preview, "c2")?.relative_path).toBe("two");
    expect(findSelectedCandidate(preview, "missing")).toBeUndefined();
    expect(findSelectedCandidate(preview, null)).toBeUndefined();
  });

  it("来源风险在前、候选风险在后", () => {
    const codes = collectSelectedRisks(makePreview(), "c1").map((risk) => risk.code);
    expect(codes).toEqual(["SOURCE_HIGH", "C1_HIGH", "C1_WARN"]);
  });

  it("未选中候选时只剩来源风险", () => {
    expect(collectSelectedRisks(makePreview(), null).map((risk) => risk.code)).toEqual([
      "SOURCE_HIGH",
    ]);
  });

  it("只返回高风险编码", () => {
    expect(requiredHighRiskIds(makePreview(), "c1")).toEqual(["SOURCE_HIGH", "C1_HIGH"]);
    expect(requiredHighRiskIds(makePreview(), "c2")).toEqual(["SOURCE_HIGH"]);
  });

  it("多选：风险与高风险编码去重，文件带候选目录前缀", () => {
    const preview = makePreview();
    const both = new Set(["c1", "c2", "c3"]);
    expect(collectRisks(preview, both).map((risk) => risk.code)).toEqual([
      "SOURCE_HIGH",
      "C1_HIGH",
      "C1_WARN",
    ]);
    expect(requiredHighRiskIdsFor(preview, both)).toEqual(["SOURCE_HIGH", "C1_HIGH"]);
    expect(selectedFiles(preview, both).map((file) => file.path)).toEqual([
      "one/SKILL.md",
      "two/SKILL.md",
    ]);
    expect(selectedFiles(preview, new Set(["c2"])).map((file) => file.path)).toEqual(["SKILL.md"]);
  });

  it("默认全选；候选 ≥ 2 个才给合集开关", () => {
    expect([...initialSelection(makePreview())]).toEqual(["c1", "c2", "c3"]);
    expect(bundleOptionAvailable(1)).toBe(false);
    expect(bundleOptionAvailable(2)).toBe(true);
  });

  it("同名已装的候选标将更新", () => {
    const [first] = makePreview().candidates;
    expect(candidateWillUpdate(first, new Set(["one"]))).toBe(true);
    expect(candidateWillUpdate(first, new Set(["other"]))).toBe(false);
  });

  it("合集默认名取目录名 / 仓库名 / 压缩包名", () => {
    expect(
      defaultBundleName({ type: "local_directory", path: "C:\\Users\\u\\.agents\\skills\\" }),
    ).toBe("skills");
    expect(defaultBundleName({ type: "local_zip", path: "/tmp/office-kit.zip" })).toBe(
      "office-kit",
    );
    expect(
      defaultBundleName({ type: "github_repo", url: "https://github.com/acme/lark-skills.git" }),
    ).toBe("lark-skills");
    expect(
      defaultBundleName({ type: "github_repo", url: "https://github.com/acme/tools/tree/main" }),
    ).toBe("tools");
    expect(
      defaultBundleName({ type: "https_archive", url: "https://example.com/dl/pack.tar.gz" }),
    ).toBe("pack");
  });

  it("文件总数以宿主 file_count 为准，没有时回退到列表长度", () => {
    const preview = makePreview();
    const [first, second] = preview.candidates;
    Object.assign(first, { file_count: 50000, files_truncated: true });
    expect(candidateFileCount(first)).toBe(50000);
    expect(candidateFileCount(second)).toBe(1);
    expect(selectedFileCount(preview, new Set(["c1", "c2", "c3"]))).toBe(50001);
    expect(selectedFiles(preview, new Set(["c1"]))).toHaveLength(1);
  });

  it("按链接判定来源类型", () => {
    expect(urlSourceType("https://github.com/acme/skills")).toBe("github_repo");
    expect(urlSourceType("https://example.com/skill.zip")).toBe("https_archive");
  });
});
