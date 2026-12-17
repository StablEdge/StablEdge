import { describe, expect, it } from "vitest";
import { getReleaseNoteBody, getReleaseNoteHeading } from "./releaseNoteText";

describe("releaseNoteText", () => {
  it("takes the first markdown heading and strips it from the body", () => {
    const entry = { body: "# New tools\nDetails" };
    expect(getReleaseNoteHeading(entry)).toBe("New tools");
    expect(getReleaseNoteBody(entry)).toBe("Details");
  });

  it("returns null without a heading and keeps the body as is", () => {
    const entry = { body: "plain text\nmore" };
    expect(getReleaseNoteHeading(entry)).toBeNull();
    expect(getReleaseNoteBody(entry)).toBe("plain text\nmore");
  });
});
