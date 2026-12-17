/**
 * 静态核对：窗口投影会推的帧类型 ⊆ 宿主 `mobile_push` 白名单。桥的其余用例把 `pushToMobile` mock 掉了，
 * 不经过宿主白名单，12-09 `conversation.turn` 漏在白名单外就没测出来。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WINDOW_PUSH_KINDS } from "./bridgePushKinds";

const FRAMES_RS = "../../../src-tauri/src/mobile/commands/frames.rs";

function pushableTypes(): Set<string> {
  const source = readFileSync(new URL(FRAMES_RS, import.meta.url), "utf-8");
  const block = /const PUSHABLE_TYPES: &\[&str\] = &\[([\s\S]*?)\];/.exec(source)?.[1] ?? "";
  return new Set([...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]));
}

describe("window push kinds", () => {
  it("every kind the bridge pushes is allowed by the host white list", () => {
    const pushable = pushableTypes();
    expect(pushable.size).toBeGreaterThan(0);
    expect(WINDOW_PUSH_KINDS.filter((kind) => !pushable.has(kind))).toEqual([]);
  });
});
