import { beforeEach, describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import {
  mimeOf,
  placeFiles,
  rememberAttachmentSize,
  resetAttachmentSizesForTest,
  splitAttachments,
} from "./messageAttachments";
import { messageWindow } from "./snapshot";

beforeEach(resetAttachmentSizesForTest);

describe("splitAttachments", () => {
  it("replaces markers with index placeholders and hides local paths", () => {
    rememberAttachmentSize("/conv/t1/in/a.png", 1234);
    const content = "<file:f1|a.png|/conv/t1/in/a.png> <file:f2|报告.PDF|/x/报告.PDF>\n看看这两个";
    expect(splitAttachments(content)).toEqual({
      text: "<file:0> <file:1>\n看看这两个",
      attachments: [
        { id: "f1", name: "a.png", mime: "image/png", size: 1234 },
        { id: "f2", name: "报告.PDF", mime: "application/pdf", size: null },
      ],
      quotes: [],
    });
    expect(splitAttachments("前<file:f|a.png|/p/a.png>后").text).toBe("前<file:0>后");
    expect(splitAttachments("纯文本")).toEqual({ text: "纯文本", attachments: [], quotes: [] });
  });

  it("turns conversation references into quotes", () => {
    const content = '<conversation:["旧对话","thread-1"]> <file:f|a.txt|/p/a.txt>\n接着做';
    expect(splitAttachments(content)).toEqual({
      text: "<file:0>\n接着做",
      attachments: [{ id: "f", name: "a.txt", mime: "text/plain", size: null }],
      quotes: [{ conversation_id: "thread-1", title: "旧对话" }],
    });
    expect(splitAttachments('<conversation:["a","t"]>\n接着做').text).toBe("接着做");
    expect(splitAttachments("<conversation:[bad]> x").text).toBe("<conversation:[bad]> x");
    expect(mimeOf("src", true)).toBe("inode/directory");
    expect(mimeOf("noext")).toBe("application/octet-stream");
  });

  it("only user messages carry attachments", () => {
    const segments = [
      { id: "u1", segType: "user", role: "user", content: "<file:f|a.txt|/p/a.txt>\nhi" },
      { id: "a1", segType: "assistant_final", role: "assistant", content: "<file:f|b|/p/b> ok" },
    ] as ChatSegment[];
    const [user, reply] = messageWindow(segments).messages;
    expect(user).toMatchObject({
      text: "<file:0>\nhi",
      attachments: [{ id: "f", name: "a.txt", mime: "text/plain" }],
    });
    expect(reply).not.toHaveProperty("attachments");
  });
});

describe("placeFiles", () => {
  const known = new Map([
    ["mf-1", "<file:a|a.png|/p/a.png>"],
    ["mf-2", "<file:b|b.txt|/p/b.txt>"],
  ]);
  it("puts files where the phone wrote them and the rest up front", () => {
    const leading = ["<file:a|a.png|/p/a.png>", "<file:b|b.txt|/p/b.txt>"];
    expect(placeFiles("看<file:mf-1>这张<file:nope>", known, leading)).toBe(
      "<file:b|b.txt|/p/b.txt>\n看<file:a|a.png|/p/a.png>这张",
    );
    expect(placeFiles("<file:mf-1><file:mf-1>", known)).toBe("<file:a|a.png|/p/a.png>");
    expect(placeFiles("  ", known, leading)).toBe(leading.join(" "));
  });
});
