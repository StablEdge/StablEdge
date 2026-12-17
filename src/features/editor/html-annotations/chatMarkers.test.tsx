import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { hydrateEditable } from "../../../components/Chat/chatInput/hydrateEditable";
import { serializeEditable } from "../../../components/Chat/chatInput/serializeEditable";
import { renderUserContent } from "../../../components/Chat/UserMessageContent";
import { composerNodes } from "../../chat/composerContent";
import { HTML_ANNOTATION_REF_ATTR } from "./constants";
import { serializeHtmlAnnotationMarker } from "./htmlAnnotationReference";
import { htmlAnnotationsIn } from "./chatMarkers";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";

describe("html annotation chat integration", () => {
  it("hydrates a marker into a chip and serializes it back unchanged", () => {
    const marker = serializeHtmlAnnotationMarker(sampleAnnotation({ text: "a ]]> <b>" }));
    const text = `before ${marker} after`;
    const el = document.createElement("div");
    hydrateEditable(el, text);
    expect(el.querySelectorAll(`[${HTML_ANNOTATION_REF_ATTR}]`)).toHaveLength(1);
    expect(serializeEditable(el)).toBe(text);
    expect(htmlAnnotationsIn(el)[0].text).toBe("a ]]> <b>");
  });

  it("keeps a malformed marker as plain text", () => {
    const el = document.createElement("div");
    hydrateEditable(el, "x <html-annotation:{oops}> y");
    expect(el.querySelector(`[${HTML_ANNOTATION_REF_ATTR}]`)).toBeNull();
    expect(serializeEditable(el)).toBe("x <html-annotation:{oops}> y");
  });

  it("inserts a chip through composer parts", () => {
    const el = document.createElement("div");
    el.append(...composerNodes([{ kind: "htmlAnnotationRef", ref: sampleAnnotation({ id: 3 }) }]));
    expect(htmlAnnotationsIn(el).map((a) => a.id)).toEqual([3]);
    expect(serializeEditable(el)).toContain("<html-annotation:");
  });

  it("renders a pill in sent bubbles without leaking the raw marker", () => {
    const marker = serializeHtmlAnnotationMarker(sampleAnnotation({ tag: "button" }));
    const { container } = render(<div>{renderUserContent(`see ${marker}`)}</div>);
    expect(container.textContent).not.toContain("<html-annotation:");
    expect(screen.getByRole("button").getAttribute("title")).toContain("make it bigger");
  });
});
