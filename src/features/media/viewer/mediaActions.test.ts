import { describe, expect, it } from "vitest";
import { pngFileName } from "./mediaActions";

describe("pngFileName", () => {
  it("swaps the extension for png", () => {
    expect(pngFileName("cat.jpg")).toBe("cat.png");
    expect(pngFileName("shot")).toBe("shot.png");
  });

  it("falls back to a timestamped name", () => {
    expect(pngFileName("", 5)).toBe("image-5.png");
    expect(pngFileName(".png", 7)).toBe("image-7.png");
  });
});
