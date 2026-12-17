/**
 * 气泡包裹（chip）表驱动用例的数据：各类 marker 与 CASES 表（只给测试用）。
 * CASES 引用测试文件里 vi.hoisted 的 mock 函数，所以由测试文件传入 mocks 构造。
 */
import { expect, type vi } from "vitest";

import {
  buildOfficeReference,
  serializeOfficeRefMarker,
} from "../../../../components/Chat/chatInput/officeReference";
import { serializeContextRefMarker } from "../../../../components/Chat/chatInput/contextReference";
import { serializeExcerptMarker } from "../../../side-ask/excerptReference";
import { serializeTerminalMarker } from "../../../terminal-workspace/selection/terminalReference";
import { serializeAnnotationMarker } from "../../../editor/markdown-annotations/annotationReference";
import { serializeHtmlAnnotationMarker } from "../../../editor/html-annotations/htmlAnnotationReference";
import { sampleAnnotation } from "../../../editor/html-annotations/htmlAnnotationTestFixtures";

type MockFn = ReturnType<typeof vi.fn>;

/** 测试文件里 vi.hoisted 出来的打开 / 定位函数。 */
export interface ChipOpenerMocks {
  revealCodeReference: MockFn;
  revealOfficeReference: MockFn;
  revealContextReference: MockFn;
  revealExcerptSource: MockFn;
  revealTerminalRef: MockFn;
  revealAnnotationRef: MockFn;
  revealHtmlAnnotation: MockFn;
  openChatFile: MockFn;
  openWith: MockFn;
  revealInFilePanel: MockFn;
  requestAbilityFocus: MockFn;
}

const OFFICE_MARKER = serializeOfficeRefMarker(
  buildOfficeReference({
    absPath: "D:/ws/r.docx",
    kind: "docx",
    locator: { kind: "docx", startBlock: 3, endBlock: 3, startBlockId: "p3", endBlockId: "p3" },
    text: "",
    workspaceRoot: null,
  }),
);
const PAGE_MARKER = serializeContextRefMarker({
  id: "ctx-1",
  kind: "web_page",
  title: "Example",
  target: "https://example.com/a",
});
const EXCERPT_MARKER = serializeExcerptMarker({
  title: "上一轮回答",
  threadId: "thread-1",
  segmentIds: ["seg-1"],
  turnCount: 1,
  chars: 3,
  text: "abc",
  before: "",
  after: "",
});
const TERMINAL_MARKER = serializeTerminalMarker({
  title: "PowerShell ws",
  shellId: "shell-1",
  owner: "user",
  threadId: null,
  shell: "pwsh",
  cwd: "D:/ws",
  logPath: "D:/logs/term.txt",
  lineStart: 1,
  lineEnd: 2,
  lines: 2,
  chars: 10,
  text: "ok",
  firstLine: "ok",
  lastLine: "ok",
});
const ANNOTATION_MARKER = serializeAnnotationMarker({
  file: "D:/ws/doc.md",
  blockLines: [10, 12],
  threads: [{ id: "a-1", lines: [10, 11], askLine: 11, targetLines: [3, 3] }],
});
const HTML_MARKER = serializeHtmlAnnotationMarker(sampleAnnotation());

export interface ChipCase {
  name: string;
  text: string;
  kind: string;
  /** 打开（双击 / Enter）后应被调用的函数及参数；null 表示什么也不做。 */
  opened: { fn: ReturnType<typeof vi.fn>; args: unknown[] } | null;
}

export function buildChipCases(mocks: ChipOpenerMocks): ChipCase[] {
  return [
    {
      name: "普通文件（编辑器能打开）",
      text: "<file:f-1|main.ts|D:/ws/main.ts>",
      kind: "file",
      opened: { fn: mocks.openChatFile, args: ["D:/ws/main.ts", { direct: true }] },
    },
    {
      name: "普通文件（编辑器打不开，走 openWith）",
      text: "<file:f-2|old.doc|D:/ws/old.doc>",
      kind: "file",
      opened: { fn: mocks.openWith, args: [{ path: "D:/ws/old.doc", source: "chatPath" }] },
    },
    {
      name: "文件夹",
      text: "<file:d-1|docs|D:/ws/docs|directory>",
      kind: "folder",
      opened: { fn: mocks.revealInFilePanel, args: ["D:/ws/docs"] },
    },
    {
      name: "视频",
      text: "<file:v-1|clip.mp4|D:/ws/clip.mp4>",
      kind: "video",
      opened: { fn: mocks.openWith, args: [{ path: "D:/ws/clip.mp4", source: "mediaViewer" }] },
    },
    {
      name: "技能",
      text: "#pdf",
      kind: "skill",
      opened: { fn: mocks.requestAbilityFocus, args: ["skill", "pdf"] },
    },
    { name: "@ 提及", text: "@alice", kind: "mention", opened: null },
    {
      name: "代码引用",
      text: '<ref:["a.ts","absolute","D:/ws/src/a.ts","",10,12]>',
      kind: "code-ref",
      opened: { fn: mocks.revealCodeReference, args: ["D:/ws/src/a.ts", 10, 12] },
    },
    {
      name: "Office 引用",
      text: OFFICE_MARKER,
      kind: "office-ref",
      opened: { fn: mocks.revealOfficeReference, args: [expect.objectContaining({ label: "L3" })] },
    },
    {
      name: "网页引用（ContextReference）",
      text: PAGE_MARKER,
      kind: "context-ref",
      opened: {
        fn: mocks.revealContextReference,
        args: [expect.objectContaining({ target: "https://example.com/a" })],
      },
    },
    {
      name: "摘录",
      text: EXCERPT_MARKER,
      kind: "excerpt",
      opened: {
        fn: mocks.revealExcerptSource,
        args: [expect.objectContaining({ threadId: "thread-1" })],
      },
    },
    {
      name: "终端引用",
      text: TERMINAL_MARKER,
      kind: "terminal-ref",
      opened: {
        fn: mocks.revealTerminalRef,
        args: [expect.objectContaining({ shellId: "shell-1" })],
      },
    },
    {
      name: "Markdown 批注",
      text: ANNOTATION_MARKER,
      kind: "annotation-ref",
      opened: {
        fn: mocks.revealAnnotationRef,
        args: [expect.objectContaining({ file: "D:/ws/doc.md" })],
      },
    },
    {
      name: "HTML 批注",
      text: HTML_MARKER,
      kind: "html-annotation",
      opened: { fn: mocks.revealHtmlAnnotation, args: [expect.objectContaining({ id: 1 })] },
    },
  ];
}
