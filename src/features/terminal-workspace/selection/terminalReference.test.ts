import { describe, expect, it } from "vitest";
import type { TerminalSessionInfo } from "../../../generated/commands";
import { captureTerminalSelection, type TerminalSelectionSource } from "./captureTerminalSelection";
import {
  TERMINAL_MARKER_RE,
  TERMINAL_REF_BODY_MAX_LINES,
  parseTerminalMarker,
  parseTerminalRef,
  serializeTerminalMarker,
  serializeTerminalRef,
  type TerminalReference,
} from "./terminalReference";

const REF: TerminalReference = {
  title: "Agent Shell my-app",
  shellId: "term-1-0",
  owner: "agent",
  threadId: "thread-42",
  shell: "power_shell",
  cwd: "D:\\work\\my-app",
  logPath: "D:\\work\\my-app\\.stabledge\\.cache\\terminal_log\\term-1-0.txt",
  lineStart: 10,
  lineEnd: 11,
  lines: 2,
  chars: 24,
  text: "PS D:\\> npm test\n> ok <3",
  firstLine: "PS D:\\> npm test",
  lastLine: "> ok <3",
};

function session(partial: Partial<TerminalSessionInfo> = {}): TerminalSessionInfo {
  return {
    shell_id: "term-1-0",
    owner: "user",
    kind: "local",
    shell: "power_shell",
    status: "running",
    command: "",
    cwd: "D:\\work\\my-app",
    created_at_ms: 1,
    exit_code: null,
    process_id: 1,
    log_path: "D:\\log.txt",
    ...partial,
  };
}

function fakeTerm(text: string, startRow = 4, endRow = 5, endCol = 3): TerminalSelectionSource {
  return {
    hasSelection: () => Boolean(text),
    getSelection: () => text,
    getSelectionPosition: () => ({
      start: { x: 0, y: startRow },
      end: { x: endCol, y: endRow },
    }),
  };
}

describe("terminal reference marker", () => {
  it("round-trips without losing < and > from terminal output", () => {
    const marker = serializeTerminalMarker(REF);
    expect(marker.match(TERMINAL_MARKER_RE)?.[0]).toBe(marker);
    const wire = JSON.parse(marker.slice("<terminal:".length, -1));
    expect(wire).toMatchObject({ owner: "agent", thread_id: "thread-42", body_included: true });
    expect(parseTerminalMarker(marker)).toMatchObject({ text: REF.text, threadId: "thread-42" });
    expect(parseTerminalRef(serializeTerminalRef(REF))).toEqual(REF);
  });

  it("omits the body over the line limit and keeps line range + anchors", () => {
    const lines = TERMINAL_REF_BODY_MAX_LINES + 1;
    const marker = serializeTerminalMarker({ ...REF, lines, text: "x" });
    const wire = JSON.parse(marker.slice("<terminal:".length, -1));
    expect(wire.body_included).toBe(false);
    expect(wire.text).toBeUndefined();
    expect(wire).toMatchObject({ line_start: 10, line_end: 11, first_line: REF.firstLine });
  });

  it("never carries a thread id for user terminals and rejects malformed markers", () => {
    const marker = serializeTerminalMarker({ ...REF, owner: "user" });
    expect(parseTerminalMarker(marker)?.threadId).toBeNull();
    expect(parseTerminalMarker("<terminal:not json>")).toBeNull();
    expect(parseTerminalMarker('<terminal:{"shell_id":"t"}>')).toBeNull();
  });
});

describe("captureTerminalSelection", () => {
  it("records agent ownership with its thread and 1-based rows", () => {
    const picked = captureTerminalSelection(
      fakeTerm("a\nb"),
      session({ owner: "agent", thread_id: "thread-7" }),
    );
    expect(picked?.ref).toMatchObject({
      owner: "agent",
      threadId: "thread-7",
      lineStart: 5,
      lineEnd: 6,
      lines: 2,
      text: "a\nb",
    });
  });

  it("drops the trailing row selected only at column 0", () => {
    const picked = captureTerminalSelection(fakeTerm("a\n", 4, 5, 0), session());
    expect(picked?.ref).toMatchObject({ lineStart: 5, lineEnd: 5, threadId: null });
  });

  it("keeps full text for copying but leaves the body out past 200 lines", () => {
    const text = Array.from({ length: 250 }, (_, i) => `line ${i + 1}`).join("\n");
    const picked = captureTerminalSelection(fakeTerm(text, 0, 249), session());
    expect(picked?.text).toBe(text);
    expect(picked?.ref).toMatchObject({
      text: "",
      lines: 250,
      firstLine: "line 1",
      lastLine: "line 250",
    });
  });

  it("returns null without a selection or session", () => {
    expect(captureTerminalSelection(fakeTerm(""), session())).toBeNull();
    expect(captureTerminalSelection(fakeTerm("a"), null)).toBeNull();
  });
});
