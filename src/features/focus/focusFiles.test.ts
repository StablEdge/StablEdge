import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import {
  addFileTarget,
  fileKey,
  fileLabel,
  filePath,
  formatBytes,
  MAX_FOCUS_FILES,
  MAX_HITS_PER_TURN,
  parseFileTargets,
  TEE_COMMANDS,
  teeCommandRows,
  type FocusFileHit,
  type FocusFileTarget,
} from "./focusFiles";
import type { FocusFileWatch } from "./focusFileStore";
import { fileAlertLines, fileTurnSections } from "./focusFileTurn";

const t = ((key: string, options?: Record<string, unknown>) =>
  `${key} ${JSON.stringify(options ?? {})}`) as unknown as TFunction;

const local: FocusFileTarget = { source: { kind: "local", path: "D:\\svc\\logs\\app.log" } };
const remote: FocusFileTarget = {
  source: { kind: "ssh", profile_id: "p1", path: "/var/log/error.log" },
  host: "prod-web-01",
};

const hit = (classId: number, patch: Partial<FocusFileHit> = {}): FocusFileHit => ({
  classId,
  keyword: "error",
  line: `ERROR kind ${classId}`,
  excerpt: `before\nERROR kind ${classId}\nafter`,
  repeats: 0,
  at: 0,
  ...patch,
});

const watch = (target: FocusFileTarget): FocusFileWatch => ({
  watchId: "fw1",
  target,
  stopped: null,
  status: null,
  pending: [],
  lastHit: null,
});

describe("focus files", () => {
  it("names local files by file name and remote ones with their connection", () => {
    expect(fileKey(local.source)).toBe("local:D:\\svc\\logs\\app.log");
    expect(fileKey(remote.source)).toBe("ssh:p1:/var/log/error.log");
    expect(fileLabel(local, t)).toBe("app.log");
    expect(fileLabel(remote, t)).toContain('"host":"prod-web-01"');
    expect(filePath(remote)).toBe("prod-web-01:/var/log/error.log");
  });

  it("reads stored files defensively, dropping duplicates and broken entries", () => {
    expect(
      parseFileTargets([
        local,
        local,
        { source: { kind: "ssh", path: "/x" } },
        { source: { kind: "local", path: "  " } },
        null,
        remote,
      ]),
    ).toEqual([local, remote]);
    expect(parseFileTargets("nope")).toEqual([]);
  });

  it("caps the number of files", () => {
    const full = Array.from({ length: MAX_FOCUS_FILES }, (_, i) => ({
      source: { kind: "local" as const, path: `D:\\l${i}.log` },
    }));
    expect(addFileTarget(full, local)).toBe(full);
  });

  it("puts each error kind with its excerpt into the turn and lists only the first few", () => {
    const hits = [hit(1, { repeats: 36 }), ...[2, 3, 4, 5].map((id) => hit(id))];
    const sections = fileTurnSections([[watch(local), hits]], t);
    expect(sections).toHaveLength(MAX_HITS_PER_TURN + 1);
    expect(sections[0]).toContain("focus.auto.file");
    expect(sections[0]).toContain("focus.file.merged");
    expect(sections[0]).toContain("```text\nbefore\nERROR kind 1\nafter\n```");
    expect(sections[MAX_HITS_PER_TURN]).toContain('focus.file.moreHits {"count":2}');
    const alerts = fileAlertLines([[watch(remote), [hit(9)]]], t);
    expect(alerts[0].endsWith("\nERROR kind 9")).toBe(true);
  });

  it("shows only the bash tee example on Linux, PowerShell and bash elsewhere", () => {
    const linux = teeCommandRows(true);
    expect(linux.map((row) => row.command)).toEqual([TEE_COMMANDS.bash]);
    for (const row of linux) {
      expect(`${row.shell} ${row.command}`).not.toMatch(/PowerShell|Tee-Object|CMD|[A-Z]:\\/);
    }
    expect(teeCommandRows(false).map((row) => row.command)).toEqual([
      TEE_COMMANDS.powershell,
      TEE_COMMANDS.bash,
    ]);
    expect(teeCommandRows(false).map((row) => row.shell)).toEqual(["PowerShell", "bash"]);
  });

  it("formats skipped sizes", () => {
    expect(formatBytes(3 * 1024 * 1024 + 200 * 1024)).toBe("3.2 MB");
    expect(formatBytes(100)).toBe("1 KB");
  });
});
