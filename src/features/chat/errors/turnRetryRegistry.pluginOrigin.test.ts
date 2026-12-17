import { beforeEach, describe, expect, it } from "vitest";

import type { SendMessageOptions } from "../../../entities/chat/types";
import {
  rememberedTurnFor,
  rememberRetryableTurn,
  resetRetryableTurnsForTests,
} from "./turnRetryRegistry";

const THREAD = "thread-a";
const STREAM = "stream-1";

function remember(message: SendMessageOptions): void {
  rememberRetryableTurn({
    tid: THREAD,
    streamId: STREAM,
    userTurnId: "turn-user",
    userSegmentId: "seg-user",
    assistantTurnId: "turn-assistant",
    message,
  });
}

describe("插件来源轮次不登记错误条重试", () => {
  beforeEach(() => resetRetryableTurnsForTests());

  it("普通轮次照常登记", () => {
    remember({ threadId: THREAD, content: "hi" });
    expect(rememberedTurnFor(THREAD, STREAM)).not.toBeNull();
  });

  it("带 pluginOrigin 的轮次不登记（run_id 是审计主键，重跑会撞号），并清掉旧登记", () => {
    remember({ threadId: THREAD, content: "hi" });
    remember({
      threadId: THREAD,
      content: "from plugin",
      pluginOrigin: {
        pluginId: "demo.notes",
        instanceId: "inst-1",
        runId: "run-1",
        surfaceKind: "workspace",
      },
    });
    expect(rememberedTurnFor(THREAD, STREAM)).toBeNull();
  });
});
