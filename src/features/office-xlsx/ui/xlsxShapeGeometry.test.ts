import { describe, expect, it } from "vitest";
import { dashArray, svgShapePath, svgStroke } from "./xlsxShapeGeometry";

describe("svgShapePath", () => {
  it("draws arrows, callouts and connectors", () => {
    expect(svgShapePath("triangle", 10, 10)?.open).toBe(false);
    expect(svgShapePath("leftArrow", 10, 5)?.transform).toBe("translate(10 0) scale(-1 1)");
    expect(svgShapePath("downArrow", 10, 40)?.transform).toBe("translate(10 0) rotate(90)");
    expect(svgShapePath("upArrow", 10, 40)?.transform).toBe("translate(0 40) rotate(-90)");
    expect(svgShapePath("straightConnector1", 30, 0)).toEqual({ d: "M0 0L30 0", open: true });
    expect(svgShapePath("bentConnector3", 20, 10)?.d).toBe("M0 0H10V10H20");
  });

  it("leaves CSS-drawn and unknown presets to the caller", () => {
    expect(svgShapePath("rect", 10, 10)).toBeNull();
    expect(svgShapePath("ellipse", 10, 10)).toBeNull();
    expect(svgShapePath("star5", 10, 10)).toBeNull();
    expect(svgShapePath("custGeom", 10, 10)).toBeNull();
  });
});

describe("dashArray / svgStroke", () => {
  it("maps OOXML dashes by line width", () => {
    expect(dashArray(null, 2)).toBeUndefined();
    expect(dashArray("sysDot", 2)).toBe("2 4");
    expect(dashArray("lgDashDot", 1)).toBe("8 3");
    expect(dashArray("dash", 1)).toBe("4 2");
  });

  it("uses file colours, else a theme class for connectors and no stroke for closed shapes", () => {
    expect(svgStroke({ color: "#112233", widthPx: 2, dash: "dash" }, false)).toEqual({
      stroke: "#112233",
      strokeWidth: 2,
      strokeDasharray: "8 4",
    });
    expect(svgStroke(null, true)).toEqual({ className: "stroke-fg-secondary", strokeWidth: 1 });
    expect(svgStroke(null, false)).toEqual({ stroke: "none" });
  });
});
