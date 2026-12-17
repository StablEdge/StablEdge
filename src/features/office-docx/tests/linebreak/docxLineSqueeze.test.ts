import { describe, expect, it } from "vitest";

import { punctuationActive, squeezeAllowed } from "../../linebreak/lineSqueeze";
import { FLAGS, lines } from "./__fixtures__/docxLineBreakerFixtures";

describe("挤压容量与生效条件", () => {
  it("compat ≤ 14 不看对齐；compat ≥ 15 只在两端对齐段落", () => {
    expect(punctuationActive({ ...FLAGS, compat: 14 })).toBe(true);
    expect(punctuationActive({ ...FLAGS, compat: 15 })).toBe(false);
    expect(punctuationActive({ ...FLAGS, compat: 15, justified: true })).toBe(true);
  });

  it("compat ≤ 14 每行 0.5em；compat ≥ 15 按 d·N ≤ 34·k·L", () => {
    expect(squeezeAllowed({ ...FLAGS, compat: 14 }, 8, 0, 10, 1)).toBe(true);
    expect(squeezeAllowed({ ...FLAGS, compat: 14 }, 8.5, 0, 10, 2)).toBe(false);
    expect(squeezeAllowed(FLAGS, 8, 1, 3, 1)).toBe(true);
    expect(squeezeAllowed(FLAGS, 8, 0.5, 3, 1)).toBe(false);
    expect(squeezeAllowed(FLAGS, 12, 10, 3, 1)).toBe(false);
    expect(squeezeAllowed(FLAGS, 1, 10, 3, 0)).toBe(false);
  });

  it("compat ≤ 14 开引号推走单元：只看每个标点 0.5em 与排到开引号为止的缺口（r13）", () => {
    const c14 = { ...FLAGS, compat: 14 };
    expect(squeezeAllowed(c14, 20, 0, 10, 3, { head: 20, forced: true })).toBe(true);
    expect(squeezeAllowed(c14, 25, 0, 10, 3, { head: 25, forced: true })).toBe(false);
    expect(squeezeAllowed(c14, 20, 0, 10, 3, { head: 8, forced: false })).toBe(true);
    expect(squeezeAllowed(c14, 20, 0, 10, 3, { head: 9, forced: false })).toBe(false);
  });
});

describe("breakLines / planLines：标点挤压与中西文间距压缩", () => {
  it("不悬挂时行尾压缩：差半个字由逗号挤掉", () => {
    const squeeze = { justified: true, overflow: false, compress: true };
    const { starts, plans } = lines("一二三，四五", 56, squeeze);
    expect(starts).toEqual([0, 4]);
    expect(plans[0]!.hang).toBeNull();
    expect(plans[0]!.extras).toEqual([0, 0, 0, -8]);
    expect(plans[0]!.width).toBe(56);
  });

  it("不悬挂的行尾标点留在本行：总缺口 ≤ 0.5em × 标点数，compat ≤ 14 的每行上限按排到前一字为止算（y24）", () => {
    const c14 = { compat: 14, compress: true, overflow: false };
    // 只有行尾一个标点：0.45em 挤得进、0.55em 推走（连同前一字）。
    expect(lines("一二三四五，六七", 88.8, c14).starts).toEqual([0, 6]);
    expect(lines("一二三四五，六七", 87.2, c14).starts).toEqual([0, 4]);
    // 行内另有 1 个标点：0.95em 挤得进（两个标点各 0.475em，超过每行 0.5em）、1.05em 推走。
    const fit = lines("一、二三四，五六", 80.8, c14);
    expect(fit.starts).toEqual([0, 6]);
    expect(fit.plans[0]!.hang).toBeNull();
    expect(fit.plans[0]!.width).toBeCloseTo(80.8);
    expect(lines("一、二三四，五六", 79.2, c14).starts).toEqual([0, 4]);
    // 行内另有 2 个标点、放不下的是标点前一字：1.45em 挤得进、1.55em 推走。
    expect(lines("一、二。三四，五六", 88.8, c14).starts).toEqual([0, 7]);
    expect(lines("一、二。三四，五六", 87.2, c14).starts).toEqual([0, 5]);
  });

  it("行尾连排两个不悬挂的标点：两个都算留在行尾，上限按排到它们前一字为止算（y37）", () => {
    const NPK = { kernPunct: false };
    const c14 = { compat: 14, compress: true, overflow: false };
    // 行内没有别的标点：两个各挤 0.5em，0.95em 挤得进、1.05em 连同前一字推走。
    expect(lines("一二三四）、五六", 80.8, c14, false, NPK).starts).toEqual([0, 6]);
    expect(lines("一二三四）、五六", 79.2, c14, false, NPK).starts).toEqual([0, 3]);
    // 行内另有 4 个标点：总容量 3em，但排到「五」为止的缺口须 ≤ 0.5em，所以 2.45em 挤得进、2.55em 推走。
    expect(lines("，一，二、三。四五）、六七", 136.8, c14, false, NPK).starts).toEqual([0, 11]);
    expect(lines("，一，二、三。四五）、六七", 135.2, c14, false, NPK).starts).toEqual([0, 8]);
    // 相邻标点照常挤时（「）」已是半宽、不再算可挤标点）界线相同：可挤「、。、」共 1.5em。
    expect(lines("一、二。三四）、五六", 96.8, c14).starts).toEqual([0, 8]);
    expect(lines("一、二。三四）、五六", 95.2, c14).starts).toEqual([0, 5]);
    // compat 15：「缺口须小于首字宽」同样按排到前一字为止算，1.05em 由 3 个标点挤掉。
    const c15 = { justified: true, compress: true, overflow: false };
    expect(lines("一、二三）、四五", 79.2, c15, false, NPK).starts).toEqual([0, 6]);
  });

  it("行尾「）、」的「、」悬挂时，「）」同样算留在行尾的标点（y37 悬挂对照）", () => {
    const c14 = { compat: 14, compress: true };
    // 「）」差 0.55em（> 每行 0.5em）：由「、）」两个标点挤掉，行尾「、」悬挂。
    const fit = lines("一、二三）、四五", 71.2, c14, false, { kernPunct: false });
    expect(fit.starts).toEqual([0, 6]);
    expect(fit.plans[0]!.hang).toBe(5);
    expect(fit.plans[0]!.width).toBeCloseTo(71.2);
  });

  it("悬挂出去的标点不算可挤标点：放不下的字推到下一行（a1 p11「室，」）", () => {
    const squeeze = { justified: true, compress: true };
    // 前 3 字占 48，「室」还差 6px；唯一的标点「，」悬挂出去，没有别的标点可挤。
    const { starts, plans } = lines("一二三室，四", 58, squeeze);
    expect(starts).toEqual([0, 3]);
    expect(plans[0]!.width).toBeLessThanOrEqual(58);
  });

  it("行内只有中西文间距、没有可挤标点时压间距（y38）", () => {
    const c14 = { compat: 14, compress: true };
    // compat 14：「一」「2」各带 4px 间距，可压一半；「四」差 3px 拉进（间距各扣 1.5px），差 5px 推走。
    const fit = lines("一12二三四五六", 85, c14);
    expect(fit.starts).toEqual([0, 6]);
    expect(fit.plans[0]!.extras).toEqual([2.5, 0, 2.5, 0, 0, 0]);
    expect(lines("一12二三四五六", 83, c14).starts).toEqual([0, 5]);
    // 间距再多，一行合计仍 ≤ 0.5em：6 处间距差 7px 拉进、差 9px 推走。
    expect(lines("一12二12三12四五六七", 145, c14).starts).toEqual([0, 11]);
    expect(lines("一12二12三12四五六七", 143, c14).starts).toEqual([0, 10]);
    // compat 15 两端对齐：d·N ≤ 20.5·间距 em·L。N = 23 + 14.75；d = 2、L = 14 拉进，d = 4、L = 12 推走；左对齐不压。
    const text = `一12${"二".repeat(20)}三四`;
    const both = { justified: true, compress: true };
    expect(lines(text, 374, both).starts).toEqual([0, 24]);
    expect(lines(text, 372, both).starts).toEqual([0, 23]);
    expect(lines(text, 374, { compress: true }).starts).toEqual([0, 23]);
  });

  it("行内有可挤标点时中西文间距不让出更多容量：缺口按间距全宽算，落版只挤标点（r15、w_57ba3755 p6）", () => {
    const c14 = { compat: 14, compress: true };
    // 「一」「2」各带 4px 间距；「三」差 10px（> 0.5em）。间距可压时只差 2px，现在推走。
    expect(lines("一12二，三四五", 78, c14).starts).toEqual([0, 5]);
    // 差 6px 放得进：只挤「，」，间距保持 4px。
    const fit = lines("一12二，三四五", 82, c14);
    expect(fit.starts).toEqual([0, 6]);
    expect(fit.plans[0]!.extras).toEqual([4, 0, 4, 0, -6, 0]);
  });

  it("compat 15：行内每 em 中西文间距在 N 里折合 29.5 字（r17、o1 p12）", () => {
    const both = { justified: true, compress: true };
    // 无间距：N = 24、d = 8、L = 8，8·24 ≤ 34·8 放得进。
    expect(lines(`一${"二".repeat(22)}，三`, 392, both).starts).toEqual([0]);
    // 「一」「2」各带 4px 间距（共 0.5em）：N = 24 + 14.75，8·38.75 > 34·8 推走「三」。
    expect(lines(`一12${"二".repeat(20)}，三`, 384, both).starts).toEqual([0, 24]);
    expect(lines(`一12${"二".repeat(20)}，三`, 386, both).starts).toEqual([0]);
  });

  it("compat 15：推走后的余量 L 不含行尾字的中西文间距（k_exact20_nogrid p8）", () => {
    const both = { justified: true, compress: true };
    // 推走「三」后行尾是「1」，宽 316（不含「1」的 4px 间距），L = 7；d = 13、N = 20 + 7.375，
    // 13·27.375 ≤ 34·2·7 放得进；按含间距的 L = 3 算会推走。
    const text = `${"二".repeat(5)}，${"二".repeat(4)}，${"二".repeat(8)}1三四四`;
    expect(lines(text, 323, both).starts).toEqual([0, 21]);
  });

  it("行尾字的中西文间距不占宽（w_24a1f457 p136）", () => {
    const squeeze = { justified: true, compress: true };
    // 「1」带 4px 间距；「四」带 4px 间距但在行尾已去掉。76 > 71，没有标点可挤，推走「四」。
    const { starts, plans } = lines("1一二三四5", 71, squeeze);
    expect(starts).toEqual([0, 4]);
    expect(plans[0]!.width).toBeLessThanOrEqual(71);
  });

  it("compat 14：放不下的字前面是开引号时挤超过 0.5em（r13、w_828635c2 p36）", () => {
    const c14 = { compat: 14, compress: true };
    // 前 5 项 80 放得下，「四」差 12px（0.75em）；可挤「，“」共 16px。
    const { starts, plans } = lines("一，二三“四五六七八", 84, c14);
    expect(starts).toEqual([0, 6]);
    expect(plans[0]!.width).toBeLessThanOrEqual(84);
    // 不是开引号时仍是每行 0.5em：同样差 12px 推走。
    expect(lines("一，二三五四五六七八", 84, c14).starts).toEqual([0, 5]);
  });

  it("compat 14：放不下的是开引号时，排到它为止的缺口 ≤ 0.5em 就连后字一起挤进（r13、p48）", () => {
    const c14 = { compat: 14, compress: true };
    // 「“」差 4px、「“四」差 20px；可挤「，，“」共 24px。
    expect(lines("，一，二“四五六七八", 76, c14).starts).toEqual([0, 6]);
    // 「“」本身就差 10px（> 0.5em）：连引号一起推走。
    expect(lines("，一，二“四五六七八", 70, c14).starts).toEqual([0, 4, 8]);
  });
});
