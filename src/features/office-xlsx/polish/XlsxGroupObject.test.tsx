import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { XlsxObjectAnchor, XlsxSheetObject } from "../../../generated/commands";
import { XLSX_EMU_PER_PX } from "./objectAnchor";
import { XlsxGroupObject } from "./XlsxGroupObject";

const px = (n: number) => n * XLSX_EMU_PER_PX;
const abs = (x: number, y: number, w: number, h: number): XlsxObjectAnchor => ({
  type: "absolute",
  editAs: null,
  from: null,
  to: null,
  ext: { cx: px(w), cy: px(h) },
  pos: { x: px(x), y: px(y) },
});
const base = { altText: null, hidden: false, rotationDeg: 0, flipH: false, flipV: false };

const group: XlsxSheetObject = {
  ...base,
  id: "d#1",
  kind: "group",
  name: "g",
  anchor: abs(0, 0, 100, 100),
  z: 0,
  rotationDeg: 90,
  group: { chOff: { x: 0, y: 0 }, chExt: { cx: px(50), cy: px(50) } },
  children: [
    { ...base, id: "d#2", kind: "shape", name: "a", anchor: abs(0, 0, 25, 25), z: 1 },
    {
      ...base,
      id: "d#3",
      kind: "picture",
      name: "b",
      anchor: abs(25, 25, 25, 25),
      z: 0,
      flipH: true,
    },
  ],
};

describe("XlsxGroupObject", () => {
  it("wraps leaves in the group transform and hands each leaf its own rect and transform", () => {
    const calls: string[] = [];
    const html = renderToStaticMarkup(
      <svg>
        <XlsxGroupObject
          object={group}
          rect={{ x: 0, y: 0, w: 100, h: 100 }}
          renderLeaf={(child, rect, transform) => {
            calls.push(`${child.id}:${rect.x},${rect.y},${rect.w}:${transform}`);
            return <rect data-id={child.id} />;
          }}
        />
      </svg>,
    );
    expect(calls).toEqual([
      "d#3:50,50,50:translate(75 75) scale(-1 1) translate(-75 -75)",
      "d#2:0,0,50:",
    ]);
    expect(html).toContain('data-xlsx-group="d#1"');
    expect(html).toContain('transform="translate(50 50) rotate(90) translate(-50 -50)"');
    expect(html.indexOf("d#3")).toBeLessThan(html.indexOf('data-id="d#2"'));
  });
});
