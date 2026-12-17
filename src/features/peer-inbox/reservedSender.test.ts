import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PEER_RESERVED_SENDER_ISSUE_INTAKE } from "./constants";
import { isReservedSender, reservedSenderLabelKey } from "./reservedSender";

const RS_AGENT_CONSTANTS = "src-tauri/src/issues/intake/agent_constants.rs";

function rustStrConst(name: string): string {
  const source = readFileSync(resolve(RS_AGENT_CONSTANTS), "utf8");
  const match = source.match(new RegExp(`pub const ${name}: &str = "([^"]*)";`));
  if (!match) throw new Error(`${name} not found in ${RS_AGENT_CONSTANTS}`);
  return match[1];
}

describe("reserved peer senders", () => {
  it("matches the host's issue-intake sender id", () => {
    expect(PEER_RESERVED_SENDER_ISSUE_INTAKE).toBe(rustStrConst("AGENT_NOTICE_FROM_THREAD"));
  });

  it("maps the reserved id to its label key and ignores real threads", () => {
    expect(reservedSenderLabelKey(PEER_RESERVED_SENDER_ISSUE_INTAKE)).toBe(
      "peer.sender.issueIntake",
    );
    expect(isReservedSender(PEER_RESERVED_SENDER_ISSUE_INTAKE)).toBe(true);
    expect(isReservedSender("thread-a")).toBe(false);
    expect(isReservedSender("toString")).toBe(false);
    expect(isReservedSender(null)).toBe(false);
    expect(isReservedSender("")).toBe(false);
  });
});
