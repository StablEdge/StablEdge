// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  buildContextReference,
  CONTEXT_REF_ATTR,
  CONTEXT_REF_CLOSE_ATTR,
} from "./contextReference";
import { createContextReferenceChip } from "./contextReferenceChip";
import { extractContextReferences, serializeEditable } from "./serializeEditable";
import { hydrateEditable } from "./hydrateEditable";

describe("contextReferenceChip", () => {
  it("serializes a chip into an inline marker and extracts the structured reference", () => {
    const el = document.createElement("div");
    const ref = buildContextReference({
      kind: "conversation",
      title: "上周的方案",
      target: "thread-42",
    })!;
    el.appendChild(document.createTextNode("参考 "));
    el.appendChild(createContextReferenceChip(ref));
    el.appendChild(document.createTextNode(" 继续"));

    expect(serializeEditable(el)).toBe('参考 <conversation:["上周的方案","thread-42"]> 继续');
    expect(extractContextReferences(el)).toEqual([ref]);
    expect(el.querySelector(`[${CONTEXT_REF_CLOSE_ATTR}="${ref.id}"]`)).not.toBeNull();
  });

  it("renders a favicon for web pages when available and the kind icon otherwise", () => {
    const withIcon = createContextReferenceChip(
      buildContextReference({
        kind: "web_page",
        title: "Docs",
        target: "https://docs.example.com",
        icon: "data:image/png;base64,AAA",
      })!,
    );
    expect(withIcon.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AAA");
    expect(withIcon.title).toBe("https://docs.example.com");

    const plain = createContextReferenceChip(
      buildContextReference({ kind: "sub_agent", title: "抓数据", target: "w-1" })!,
    );
    expect(plain.querySelector("img")).toBeNull();
    expect(plain.querySelector("svg")).not.toBeNull();
    expect(plain.title).toBe("抓数据 · w-1");
  });

  it("hydrates markers of every kind back into chips when editing a sent message", () => {
    const el = document.createElement("div");
    hydrateEditable(
      el,
      '看 <conversation:["A","t-1"]> 和 <page:["B","https://b.c"]> 与 <subagent:["C","w-1"]>',
    );
    const chips = Array.from(el.querySelectorAll(`[${CONTEXT_REF_ATTR}]`));
    expect(chips).toHaveLength(3);
    expect(extractContextReferences(el).map((r) => r.kind)).toEqual([
      "conversation",
      "web_page",
      "sub_agent",
    ]);
    expect(el.textContent).toContain("看 ");
    expect(el.textContent).toContain(" 和 ");
  });
});
