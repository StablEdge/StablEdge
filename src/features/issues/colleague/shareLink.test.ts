import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { toColleagueConversationId } from "../../messages/panel-focus/conversationId";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { messageConversationIdOf } from "./shareLink";

const SHARE_UUID = "7d1f0c7e-0000-4000-8000-000000000001";
const SHARE_DEEPLINK_PREFIX = TEAM_SHARE.deeplinkPrefix;

describe("messageConversationIdOf", () => {
  it("已经是会话 id 的原样返回", () => {
    const id = toColleagueConversationId(SHARE_UUID);
    expect(messageConversationIdOf(id)).toBe(id);
  });

  it("来源深链换成那条转发的会话 id", () => {
    expect(messageConversationIdOf(`${SHARE_DEEPLINK_PREFIX}${SHARE_UUID}`)).toBe(
      toColleagueConversationId(SHARE_UUID),
    );
  });

  it("网页链接、别的文字、只有前缀没有 id 的都不是", () => {
    expect(messageConversationIdOf("https://github.com/acme/app/issues/3")).toBeNull();
    expect(messageConversationIdOf("release/0.4.5")).toBeNull();
    expect(messageConversationIdOf(SHARE_DEEPLINK_PREFIX)).toBeNull();
  });

  it("深链前缀与宿主一致", () => {
    // 宿主的值按形态放在 flavor.rs，第一处是团队版（`not(feature = "me")`）。
    const rust = readFileSync(resolve(process.cwd(), "src-tauri/src/flavor.rs"), "utf8");
    expect(/pub const SHARE_DEEPLINK_PREFIX: &str = "([^"]*)";/.exec(rust)?.[1]).toBe(
      SHARE_DEEPLINK_PREFIX,
    );
  });
});
