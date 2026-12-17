import i18next from "i18next";
import { beforeAll, describe, expect, it } from "vitest";
import { annotationsToChatText, quotePreview, selectionToChatText } from "./annotationChat";
import type { MarkdownAnnotation } from "./annotationFormat";
import { QUOTE_PREVIEW_CHARS } from "./constants";

const i18n = i18next.createInstance();

beforeAll(async () => {
  await i18n.init({
    lng: "en-US",
    resources: {
      "en-US": {
        translation: {
          "annotations.chatHeader": "Notes on {{file}}:",
          "annotations.chatNoteLabel": "Note: ",
          "annotations.selectionHeader": "From {{file}}:",
        },
      },
    },
  });
});

describe("selectionToChatText", () => {
  it("quotes the selection under its file path", () => {
    expect(selectionToChatText("D:/repo/docs/a.md", "line 1\nline 2\n", i18n.t)).toBe(
      "From D:/repo/docs/a.md:\n> line 1\n> line 2",
    );
  });

  it("falls back to a bare quote without a path", () => {
    expect(selectionToChatText("", "only", i18n.t)).toBe("> only");
  });
});

function annotation(quote: string, note: string): MarkdownAnnotation {
  return {
    id: quote,
    color: "yellow",
    quote,
    prefix: "",
    suffix: "",
    note,
    createdAt: "",
    replies: [],
  };
}

describe("annotationsToChatText", () => {
  it("quotes each passage and appends its note", () => {
    const text = annotationsToChatText(
      "guide.md",
      [annotation("first\nsecond", " fix this "), annotation("only highlight", "")],
      i18n.t,
    );
    expect(text).toBe(
      ["Notes on guide.md:", "> first\n> second\nNote: fix this", "> only highlight"].join("\n\n"),
    );
  });
});

describe("annotationsToChatText label spacing", () => {
  it("adds a space after a half-width colon label that lost it in translation", async () => {
    const de = i18next.createInstance();
    await de.init({
      lng: "de-DE",
      resources: {
        "de-DE": {
          translation: {
            "annotations.chatHeader": "Hinweise zu {{file}}:",
            "annotations.chatNoteLabel": "Hinweis:",
          },
        },
      },
    });
    expect(annotationsToChatText("a.md", [annotation("q", "n")], de.t)).toBe(
      "Hinweise zu a.md:\n\n> q\nHinweis: n",
    );
  });
});

describe("quotePreview", () => {
  it("flattens whitespace and truncates long quotes", () => {
    expect(quotePreview("a\n  b")).toBe("a b");
    const long = "x".repeat(QUOTE_PREVIEW_CHARS + 5);
    expect(quotePreview(long)).toBe(`${"x".repeat(QUOTE_PREVIEW_CHARS)}…`);
  });
});
