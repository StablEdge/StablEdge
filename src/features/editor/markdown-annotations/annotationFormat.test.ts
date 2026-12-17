import { describe, expect, it } from "vitest";
import {
  hasAgentReply,
  isAwaitingReply,
  joinAnnotations,
  splitAnnotations,
  type MarkdownAnnotation,
} from "./annotationFormat";
import { ANNOTATION_BLOCK_BEGIN, DEFAULT_ANNOTATION_COLOR } from "./constants";

const NOTE: MarkdownAnnotation = {
  id: "a-1",
  color: "green",
  quote: 'say "hi" <b> & -- bye',
  prefix: "before ",
  suffix: " after",
  note: "line one\nline two -- end -->",
  createdAt: "2026-10-24T00:00:00.000Z",
  replies: [],
};

const THREAD: MarkdownAnnotation = {
  ...NOTE,
  id: "a-2",
  replies: [
    { id: "r-1", role: "agent", text: "answer -- with <tags>\nand lines", createdAt: "t1" },
    { id: "u-1", role: "user", text: "follow up", createdAt: "t2" },
  ],
};

describe("annotationFormat", () => {
  it("returns content untouched when there is no block", () => {
    expect(splitAnnotations("# Title\n\nBody\n")).toEqual({
      body: "# Title\n\nBody\n",
      annotations: [],
    });
  });

  it("round-trips body and annotations, escaping comment-breaking text", () => {
    const body = "# Title\n\nBody\n";
    const content = joinAnnotations(body, [NOTE]);

    expect(content.startsWith(body)).toBe(true);
    expect(content).toContain(ANNOTATION_BLOCK_BEGIN);
    // 块里只能有一个注释结束符，否则其他渲染器会把后半段当正文显示。
    expect(content.split("-->")).toHaveLength(2);
    expect(content.slice(content.indexOf(ANNOTATION_BLOCK_BEGIN)).split("\n")).toHaveLength(4);
    expect(splitAnnotations(content)).toEqual({ body, annotations: [NOTE] });
  });

  it("writes v2 threads one tag per line and reads them back", () => {
    const body = "Body\n";
    const content = joinAnnotations(body, [THREAD, NOTE]);
    const lines = content.split("\n");
    expect(lines[2]).toBe(ANNOTATION_BLOCK_BEGIN);
    expect(lines[3]).toMatch(/^<mark-user data-id="a-2" data-color="green"/);
    expect(lines[4]).toMatch(/^<response-agent data-id="r-1" data-for="a-2"/);
    expect(lines[5]).toMatch(/^<mark-user data-id="u-1" data-for="a-2"/);
    expect(lines[6]).toMatch(/^<mark-user data-id="a-1"/);
    expect(content.split("-->")).toHaveLength(2);
    expect(splitAnnotations(content)).toEqual({ body, annotations: [THREAD, NOTE] });
  });

  it("keeps CRLF line endings and drops the block when no annotations remain", () => {
    const body = "a\r\nb\r\n";
    const content = joinAnnotations(body, [NOTE]);
    expect(content).toContain(`\r\n${ANNOTATION_BLOCK_BEGIN}\r\n`);
    const { body: parsed } = splitAnnotations(content);
    expect(parsed).toBe(body);
    expect(joinAnnotations(parsed, [])).toBe(body);
  });

  it("reads v1 <mark> blocks and skips malformed marks", () => {
    const content = [
      "Body",
      "",
      "<!-- stabledge:annotations v1",
      '<mark data-color="yellow">no id</mark>',
      '<mark data-id="a-2" data-color="purple" data-quote="Body">x</mark>',
      "-->",
      "",
    ].join("\n");
    const { body, annotations } = splitAnnotations(content);
    expect(body).toBe("Body\n");
    expect(annotations).toHaveLength(1);
    expect(annotations[0]).toMatchObject({
      id: "a-2",
      color: DEFAULT_ANNOTATION_COLOR,
      quote: "Body",
      note: "x",
      replies: [],
    });
  });

  it("tolerates hand-written agent replies missing data-for / data-id and drops orphans", () => {
    const content = [
      "Body",
      "",
      ANNOTATION_BLOCK_BEGIN,
      '<response-agent data-for="nobody">orphan</response-agent>',
      '<mark-user data-id="a-1" data-color="blue" data-quote="Body">why?</mark-user>',
      "<response-agent>raw reply with < and -- kept</response-agent>",
      "-->",
      "",
    ].join("\n");
    const [only] = splitAnnotations(content).annotations;
    expect(only.replies).toEqual([
      { id: "a-1-agent-1", role: "agent", text: "raw reply with < and -- kept", createdAt: "" },
    ]);
    // 补的 id 写回后保持不变，下次读出来还是同一条。
    const again = splitAnnotations(joinAnnotations("Body\n", [only])).annotations[0];
    expect(again.replies[0].id).toBe("a-1-agent-1");
  });

  it("tracks whether a thread is waiting for the agent", () => {
    expect(isAwaitingReply(NOTE)).toBe(true);
    expect(hasAgentReply(NOTE)).toBe(false);
    expect(isAwaitingReply(THREAD)).toBe(true);
    expect(hasAgentReply(THREAD)).toBe(true);
    const answered = { ...THREAD, replies: THREAD.replies.slice(0, 1) };
    expect(isAwaitingReply(answered)).toBe(false);
  });
});
