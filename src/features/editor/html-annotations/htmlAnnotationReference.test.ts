import { describe, expect, it } from "vitest";
import {
  htmlAnnotationFromUnknown,
  parseHtmlAnnotationMarker,
  serializeHtmlAnnotationMarker,
} from "./htmlAnnotationReference";
import { withHtmlAnnotationImages, htmlAnnotationsInText } from "./chatMarkers";
import { sampleAnnotation } from "./htmlAnnotationTestFixtures";

describe("html annotation marker", () => {
  it("round-trips and never contains raw angle brackets inside the JSON", () => {
    const annotation = sampleAnnotation({ text: "a > b <script>", comment: "x</html-annotation>" });
    const marker = serializeHtmlAnnotationMarker(annotation);
    const inner = marker.slice("<html-annotation:".length, -1);
    expect(inner).not.toMatch(/[<>]/);
    expect(parseHtmlAnnotationMarker(marker)).toEqual(annotation);
  });

  it("rejects wrong schema version, missing comment and unknown kind", () => {
    expect(htmlAnnotationFromUnknown({ ...sampleAnnotation(), schema_version: 2 })).toBeNull();
    expect(htmlAnnotationFromUnknown({ ...sampleAnnotation(), comment: "  " })).toBeNull();
    expect(htmlAnnotationFromUnknown({ ...sampleAnnotation(), kind: "box" })).toBeNull();
    expect(htmlAnnotationFromUnknown({ ...sampleAnnotation(), left: 1.5 })).toBeNull();
    expect(parseHtmlAnnotationMarker("<html-annotation:{bad}>")).toBeNull();
  });

  it("clips untrusted page text to contract limits", () => {
    const parsed = htmlAnnotationFromUnknown({ ...sampleAnnotation(), text: "x".repeat(900) });
    expect(parsed?.text.length).toBe(201);
  });

  it("keeps multi-select targets through the marker, dropping malformed items", () => {
    const target = {
      selector: "#other",
      tag: "p",
      text: "World",
      lines: "2",
      approx: false,
      left: 10,
      top: 100,
      width: 200,
      height: 40,
      styles: null,
    };
    const annotation = sampleAnnotation({ targets: [target] });
    expect(parseHtmlAnnotationMarker(serializeHtmlAnnotationMarker(annotation))).toEqual(
      annotation,
    );
    const parsed = htmlAnnotationFromUnknown({
      ...sampleAnnotation(),
      targets: [target, "bogus", { ...target, left: 1.5 }],
    });
    expect(parsed?.targets).toEqual([target]);
    expect(htmlAnnotationFromUnknown(sampleAnnotation())).not.toHaveProperty("targets");
  });

  it("finds annotations in message text", () => {
    const text = `a ${serializeHtmlAnnotationMarker(sampleAnnotation())} b ${serializeHtmlAnnotationMarker(sampleAnnotation({ id: 2 }))}`;
    expect(htmlAnnotationsInText(text).map((a) => a.id)).toEqual([1, 2]);
  });
});

describe("withHtmlAnnotationImages", () => {
  it("appends deduplicated screenshots after existing images, capped per message", () => {
    const shots = Array.from({ length: 9 }, (_, i) =>
      sampleAnnotation({ id: i + 1, screenshot: `C:/t/in/s${i % 8}.jpg` }),
    );
    const images = withHtmlAnnotationImages(
      [{ path: "C:/a.png", name: "a.png", mime_type: "image/png" }],
      shots,
    );
    expect(images[0].path).toBe("C:/a.png");
    expect(images.length).toBe(1 + 6);
    expect(new Set(images.map((i) => i.path)).size).toBe(images.length);
    expect(images[1]).toEqual({ path: "C:/t/in/s0.jpg", name: "s0.jpg", mime_type: "image/jpeg" });
  });

  it("returns the same array when no annotation has a screenshot", () => {
    const images = [{ path: "C:/a.png", name: "a.png", mime_type: "image/png" }];
    expect(withHtmlAnnotationImages(images, [sampleAnnotation()])).toBe(images);
  });
});
