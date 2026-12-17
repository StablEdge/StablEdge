import { describe, expect, it } from "vitest";
import {
  addSender,
  approvalCommandText,
  bindSenderIds,
  DEFAULT_REMOTE_CONFIG,
  MAX_REMOTE_SENDERS,
  newConfirmCode,
  parseRemoteCommand,
  parseRemoteConfig,
  remoteActive,
  remoteBlocker,
  senderLabel,
  type FocusRemoteConfig,
} from "./focusRemote";

const bound: FocusRemoteConfig = {
  ...DEFAULT_REMOTE_CONFIG,
  enabled: true,
  provider: "dingtalk",
  accountId: "ops-bot",
  peerId: "cid-1",
  senders: [{ id: "u1", name: "李四" }],
};

describe("focus remote config", () => {
  it("only blocks start when remote relay is on and something is missing", () => {
    expect(remoteBlocker(undefined)).toBeNull();
    expect(remoteBlocker(DEFAULT_REMOTE_CONFIG)).toBeNull();
    expect(remoteBlocker({ ...bound, peerId: "" })).toBe("peer");
    expect(remoteBlocker({ ...bound, senders: [] })).toBe("senders");
    expect(remoteBlocker({ ...bound, senders: [], sendersOnly: false })).toBeNull();
    expect(remoteActive(bound)).toBe(true);
    expect(remoteActive({ ...bound, enabled: false })).toBe(false);
  });

  it("hands the host an empty allowlist when every sender is accepted", () => {
    expect(bindSenderIds(bound)).toEqual(["u1"]);
    expect(bindSenderIds({ ...bound, sendersOnly: false })).toEqual([]);
  });

  it("parses stored settings defensively", () => {
    expect(parseRemoteConfig(null)).toBeUndefined();
    expect(
      parseRemoteConfig({ ...bound, senders: [{ id: "u1", name: "李四" }, { id: "" }, "x"] }),
    ).toEqual(bound);
    expect(parseRemoteConfig({ enabled: "yes" })).toEqual(DEFAULT_REMOTE_CONFIG);
  });

  it("adds each sender once and caps the list", () => {
    expect(addSender(bound.senders, { id: "u1" })).toBe(bound.senders);
    const many = Array.from({ length: MAX_REMOTE_SENDERS }, (_, i) => ({ id: `u${i}` }));
    expect(addSender(many, { id: "new" })).toBe(many);
    expect(addSender([], { id: "u2", name: "王五" })).toEqual([{ id: "u2", name: "王五" }]);
  });

  it("labels senders by nickname or the tail of their id", () => {
    expect(senderLabel({ id: "u1", name: "李四" })).toBe("李四");
    expect(senderLabel({ id: "ou_1234567890" })).toBe("…567890");
  });
});

describe("remote commands", () => {
  it("recognises the focus commands with either exclamation mark", () => {
    expect(parseRemoteCommand("!状态")).toEqual({ kind: "status" });
    expect(parseRemoteCommand(" ！结束专注 ")).toEqual({ kind: "stop" });
    expect(parseRemoteCommand("!确认 4821")).toEqual({ kind: "confirm", code: "4821" });
    expect(parseRemoteCommand("!確認 4821")).toEqual({ kind: "confirm", code: "4821" });
    expect(parseRemoteCommand("!reject 0042")).toEqual({ kind: "reject", code: "0042" });
    expect(parseRemoteCommand("!确认")).toEqual({ kind: "confirm", code: "" });
    expect(parseRemoteCommand("!model gpt")).toEqual({ kind: "unknown" });
  });

  it("leaves ordinary messages for the focus thread", () => {
    expect(parseRemoteCommand("先别重启，看下磁盘")).toBeNull();
    expect(parseRemoteCommand("确认 4821")).toBeNull();
  });

  it("issues 4-digit codes that avoid live ones", () => {
    const rolls = ["4821", "4821", "0042"];
    expect(newConfirmCode(new Set(["4821"]), () => rolls.shift()!)).toBe("0042");
    expect(newConfirmCode(new Set())).toMatch(/^\d{4}$/);
  });

  it("previews the command behind a confirmation card", () => {
    expect(approvalCommandText({ action: "write", input: "sudo reboot\n" })).toBe("sudo reboot");
    expect(approvalCommandText({ command: "x".repeat(400) })).toHaveLength(301);
    expect(approvalCommandText({})).toBe("");
  });
});
