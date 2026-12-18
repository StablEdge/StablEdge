import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../../entities/chat/types";
import { buildRenderTurns, createSegment } from "../../../stores/renderTurns";
import { isSystemTurn, sendAnchorId, SYSTEM_TURN_SOURCE, systemTurnView } from "./systemTurn";
import { segmentHasAttachments } from "./userSegmentProjection";

const user = (over: Partial<RenderTurn>): RenderTurn => ({
  turnId: "u1",
  role: "user",
  createdAt: 0,
  endedAt: 0,
  parts: [],
  toolCalls: [],
  ...over,
});

describe("systemTurn", () => {
  it("有正文的普通用户消息不是系统轮", () => {
    expect(isSystemTurn(user({ userText: "帮我看看" }))).toBe(false);
    expect(isSystemTurn({ role: "assistant", userText: "" })).toBe(false);
  });

  it("正文为空（只有 definition）、带 systemOrigin 或以送达标记开头的都是系统轮", () => {
    expect(isSystemTurn(user({ userText: "" }))).toBe(true);
    expect(isSystemTurn(user({ userText: "  \n" }))).toBe(true);
    expect(isSystemTurn(user({ userText: undefined }))).toBe(true);
    expect(isSystemTurn(user({ userText: "正文", systemOrigin: "peer_message" }))).toBe(true);
    expect(isSystemTurn(user({ userText: "正文", systemOrigin: "future_origin" }))).toBe(true);
    expect(isSystemTurn(user({ userText: "【子代理提问】你派到后台的子代理暂停了" }))).toBe(true);
  });

  it("只有本人发送触发置顶；纯图片和本人点的示例卡不误判为插件自动发起", () => {
    const [plugin, starter] = buildRenderTurns([
      createSegment("t", "plugin", 1, "user", "user", "插件发起", {
        metadata: { pluginOrigin: { pluginId: "p", runId: "r", surfaceKind: "page" } },
      }),
      createSegment("t", "starter", 2, "user", "user", "示例", {
        metadata: { starterOrigin: { pluginId: "p", pluginName: "P", cardId: "c" } },
      }),
    ]);
    expect(isSystemTurn(plugin)).toBe(false);
    expect(sendAnchorId(plugin)).toBeNull();
    expect(sendAnchorId(starter)).toBe("starter");
    expect(sendAnchorId(user({ hasAttachments: true }))).toBe("u1");
    expect(sendAnchorId(user({ userText: "送达", midRound: true }))).toBeNull();
    expect(sendAnchorId(user({ userText: "【子代理提问】结论" }))).toBeNull();
    expect(sendAnchorId(user({}))).toBeNull();
  });

  it("按来源投影：来信、子代理（带名称）、其它", () => {
    expect(systemTurnView(user({ userText: "信", systemOrigin: "peer_message" }))).toEqual({
      source: SYSTEM_TURN_SOURCE.PEER,
      names: [],
      body: "信",
    });
    const wake = "【后台子代理结论送达】结论：\n\n### builder「坏标题";
    expect(systemTurnView(user({ userText: wake, systemOrigin: "subagent_results" }))).toEqual({
      source: SYSTEM_TURN_SOURCE.SUBAGENT,
      names: ["builder"],
      body: wake,
    });
    expect(systemTurnView(user({ userText: "续", systemOrigin: "plugin_resume" }))).toEqual({
      source: SYSTEM_TURN_SOURCE.PLUGIN,
      names: [],
      body: "续",
    });
    expect(systemTurnView(user({ userText: "", systemOrigin: "other" }))).toEqual({
      source: SYSTEM_TURN_SOURCE.GENERIC,
      names: [],
      body: "",
    });
  });

  it("renderTurns 把用户段 metadata.systemOrigin 投影到 turn 上，落库格式不变", () => {
    const segment = createSegment("t", "turn-user-1", 1, "user", "user", "", {
      metadata: { systemOrigin: "subagent_results", modelContent: "<definition-foot>…" },
    });
    const [turn] = buildRenderTurns([segment]);
    expect(turn.systemOrigin).toBe("subagent_results");
    expect(turn.userText).toBe("");
    const [plain] = buildRenderTurns([createSegment("t", "turn-user-2", 2, "user", "user", "hi")]);
    expect(plain.systemOrigin).toBeUndefined();
  });

  it("正文为空但带附件的是用户轮；systemOrigin 仍优先", () => {
    const image = { path: "C:/a.png", name: "a.png", mime_type: "image/png" };
    const [turn] = buildRenderTurns([
      createSegment("t", "turn-user-3", 3, "user", "user", "", {
        metadata: { imageAttachments: [image] },
      }),
    ]);
    expect(turn.hasAttachments).toBe(true);
    expect(isSystemTurn(turn)).toBe(false);
    expect(isSystemTurn({ ...turn, systemOrigin: "peer_message" })).toBe(true);
    const [empty] = buildRenderTurns([
      createSegment("t", "turn-user-4", 4, "user", "user", "", {
        metadata: { imageAttachments: [] },
      }),
    ]);
    expect(isSystemTurn(empty)).toBe(true);
  });

  it("只认实际落库的附件键：imageAttachments 与旧数据 image_attachments", () => {
    const image = [{ path: "C:/a.png", name: "a.png", mime_type: "image/png" }];
    expect(segmentHasAttachments({ metadata: { image_attachments: image } })).toBe(true);
    expect(segmentHasAttachments({ metadata: { imageAttachments: image } })).toBe(true);
    expect(segmentHasAttachments({ metadata: { fileAttachments: image } })).toBe(false);
    expect(segmentHasAttachments({ metadata: { attachments: image } })).toBe(false);
  });
});
