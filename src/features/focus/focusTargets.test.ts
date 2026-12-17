import { describe, expect, it } from "vitest";
import type { WindowInfo } from "../../generated/commands";
import {
  displayCandidate,
  isPortalCandidate,
  portalCandidate,
  reconcileTargets,
  resolveTarget,
  showNoCandidatesNote,
  windowCandidate,
  type FocusCandidate,
} from "./focusTargets";

function win(hwnd: number, title: string, process_name = "WindowsTerminal.exe"): FocusCandidate {
  const info: WindowInfo = {
    hwnd,
    title,
    process_name,
    pid: 1,
    width: 800,
    height: 600,
    minimized: false,
  };
  return windowCandidate(info);
}

const display = (index: number) =>
  displayCandidate({
    index,
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    scale_factor: 1,
    primary: false,
  });

describe("showNoCandidatesNote", () => {
  it("only says so when there are neither screens, windows nor terminals", () => {
    expect(showNoCandidatesNote(0, 0)).toBe(true);
    expect(showNoCandidatesNote(0, 2)).toBe(false);
    expect(showNoCandidatesNote(3, 0)).toBe(false);
  });
});

describe("portalCandidate", () => {
  it("files a system-dialog pick as a screen or a window and keeps it when nothing is listed", () => {
    const screen = portalCandidate({
      target: { kind: "portal", id: "p-1" },
      kind: "monitor",
      width: 2560,
      height: 1440,
    });
    expect(screen.kind).toBe("display");
    expect(screen.key).toBe("portal:p-1");
    expect(isPortalCandidate(screen)).toBe(true);
    expect(resolveTarget(screen, [])).toEqual({ status: "ok", candidate: screen });

    const appWindow = portalCandidate({
      target: { kind: "portal", id: "p-2" },
      kind: "window",
      width: null,
      height: null,
    });
    expect(appWindow.kind).toBe("window");
    expect(appWindow.info.width).toBe(0);
  });
});

describe("resolveTarget", () => {
  it("keeps a window with the same handle and app", () => {
    const now = win(11, "Terminal — build");
    expect(resolveTarget(win(11, "Terminal"), [now])).toEqual({ status: "ok", candidate: now });
  });

  it("finds a reopened window by app and title", () => {
    const now = win(42, "Terminal");
    expect(resolveTarget(win(11, "Terminal"), [win(41, "Other"), now])).toEqual({
      status: "ok",
      candidate: now,
    });
  });

  it("does not trust a reused handle from another app", () => {
    const saved = win(11, "Terminal");
    expect(resolveTarget(saved, [win(11, "Terminal", "Chat.exe")]).status).toBe("app_lost");
  });

  it("tells a closed app from a missing window", () => {
    const saved = win(11, "Terminal");
    expect(resolveTarget(saved, [win(42, "Another tab")])).toEqual({
      status: "frame_lost",
      candidate: saved,
    });
    expect(resolveTarget(saved, [win(42, "Terminal", "Chat.exe")]).status).toBe("app_lost");
  });

  it("matches displays by index", () => {
    expect(resolveTarget(display(1), [display(0), display(1)]).status).toBe("ok");
    expect(resolveTarget(display(1), [display(0)]).status).toBe("frame_lost");
  });
});

describe("reconcileTargets", () => {
  it("rebinds handles, carries regions to the new key and keeps lost targets", () => {
    const crop = { crop: null, masks: [] };
    const lost = win(12, "Gone", "Gone.exe");
    const result = reconcileTargets(
      [win(11, "Terminal"), lost],
      { "window:11": crop, "window:12": crop },
      [win(42, "Terminal")],
    );
    expect(result.changed).toBe(true);
    expect(result.targets.map((t) => t.key)).toEqual(["window:42", "window:12"]);
    expect(result.regions).toEqual({ "window:42": crop, "window:12": crop });
  });

  it("returns the same objects when nothing changed", () => {
    const targets = [win(11, "Terminal")];
    const regions = {};
    const result = reconcileTargets(targets, regions, [win(11, "Terminal")]);
    expect(result).toEqual({ targets, regions, changed: false });
    expect(result.targets).toBe(targets);
  });

  it("records a new title so the next restart can still find the window", () => {
    const result = reconcileTargets([win(11, "Terminal")], {}, [win(11, "Terminal — npm")]);
    expect(result.changed).toBe(true);
    expect(result.targets[0].kind === "window" && result.targets[0].info.title).toBe(
      "Terminal — npm",
    );
  });

  it("drops a second target that resolves to the same window", () => {
    const result = reconcileTargets([win(11, "Terminal"), win(12, "Terminal")], {}, [
      win(42, "Terminal"),
    ]);
    expect(result.targets.map((t) => t.key)).toEqual(["window:42"]);
  });
});
