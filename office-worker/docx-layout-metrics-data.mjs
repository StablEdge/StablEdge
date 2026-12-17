/**
 * 缺字体行高的自有实测表：文档请求的字体本机没装时，WPS 对一部分常见中文字体仍按该字体自己的行高排版
 * （字形另由替换字体画），对另一部分则按回退字体排。这张表记录黑盒量到的结果，
 * 让没装 WPS 的机器也能排出相同的行高。
 *
 * 出处：2026-11-12，WPS 12.1.0.29690，自造样例 bb1–bb5_missing_font_metrics（生成器
 * probes/fidelity/gen/samples_blackbox.py）。每种字体 × 12/16pt × 纯中文、纯西文、中西混排、连续空段，
 * 无行网格、单倍行距，量 WPS 排版输出里段内相邻行顶之差和行顶到基线的距离。
 * 数字只来自排版输出，没有读取 WPS 安装目录里的任何文件；候选字体名按公开常识列出。
 * 只在一台机器、一个 WPS 版本上量过。
 *
 * 每个量过的字体按同一套规则归类：
 * - 按回退字体排（AS_FALLBACK）：中文行、混排行在两个字号下都与已安装的宋体对照同高（差 ≤0.1pt）；
 * - 精确（MEASURED）：四类行的行距一致（差 ≤0.06pt），12pt 与 16pt 的「行距/字号」相差 ≤0.005，
 *   入表值对每类行的预测与实测相差 ≤0.05pt；
 * - 近似（MEASURED_APPROX）：四类行不一致，取中文行和空段的值，纯西文行、混排行有小误差。
 * 本机已装的字体量不出缺字体行为，不进表。
 *
 * 这是按字体名索引的数据（用户 11-12 同意的唯一例外）；排版代码里仍不按字体名分支。
 */

/** 是否使用这张实测表。与读取 WPS 度量表的开关互相独立，两者都默认开。 */
export const MEASURED_LAYOUT_METRICS_ENABLED = true;

const UNITS_PER_EM = 10000;
/** 前端东亚行高公式里的系数：行高/字号 = (winAscent+winDescent)/em × 1.3。 */
const EAST_ASIAN_LINE_FACTOR = 1.3;

/** [字体名, 行距/字号, 行顶到基线/字号] */
const MEASURED = [
  ["方正仿宋_GBK", 1.4493, 1.03],
  ["方正楷体_GBK", 1.4218, 1.023],
  ["方正黑体_GBK", 1.4569, 1.06],
  ["方正书宋_GBK", 1.4648, 1.066],
  ["方正小标宋_GBK", 1.5232, 1.04],
  ["方正大标宋_GBK", 1.4766, 1.033],
  ["方正楷体简体", 1.4179, 1.023],
  ["方正黑体简体", 1.5273, 1.073],
  ["方正书宋简体", 1.4921, 1.037],
  ["方正小标宋简体", 1.5233, 1.039],
  ["方正大标宋简体", 1.4843, 1.044],
  ["方正大黑简体", 1.5233, 1.066],
  ["华文中宋", 1.479, 1.082],
  ["华文仿宋", 1.4561, 1.029],
  ["华文楷体", 1.4559, 1.028],
  ["华文宋体", 1.4558, 1.029],
  ["华文细黑", 1.403, 1.032],
  ["华文行楷", 1.3659, 0.919],
  ["华文隶书", 1.3148, 0.903],
  ["思源黑体", 1.882, 1.375],
];

/**
 * 近似：实测 12pt 中文 17.52、西文 17.39、混排 17.62、空段 17.53（16pt 23.38 / 23.19 / 23.50 / 23.38）。
 * 现有度量形状表达不了四类行各不相同，取中文行和空段的值，西文行、混排行最大差 0.19pt。
 */
const MEASURED_APPROX = [["方正仿宋简体", 1.461, 1.043]];

/** 实测按回退字体排的字体：查到时直接用回退字体的度量，不再查 WPS 度量表。 */
const AS_FALLBACK = [
  "长城小标宋体",
  "仿宋_GB2312",
  "楷体_GB2312",
  "方正姚体",
  "方正舒体",
  "华文黑体",
  "华文新魏",
  "思源宋体",
  "幼圆",
  "隶书",
  "STSong",
  "STHeiti",
  "STKaiti",
  "STFangsong",
  "PingFang SC",
  "Songti SC",
  "Heiti SC",
  "Hiragino Sans GB",
  "Source Han Sans SC",
  "Noto Sans CJK SC",
  "Noto Serif CJK SC",
];

/**
 * 按回退字体排的字体里，西文字母仍由东亚回退来画的（纯西文行是宋体行高）。表里其余按回退排的字体、
 * 以及表里没有的缺字体，西文字母由 ANSI 缺省字体来画、纯西文行是它的行高。
 * 出处：2026-11-19，同一台机器、同一 WPS 版本，bb1–bb5 的纯西文段（12pt）：PDF 里画西文字母的字体
 * 和行距——下面四款为 SimSun / SimHei / WPS 自带字体、行距 15.6；方正姚体、方正舒体、华文新魏、幼圆、
 * ST* 与苹果字体名、思源黑体的英文名、Noto CJK、表里没有的名字均为 ArialMT、行距 13.8。
 */
const WESTERN_FROM_EAST_ASIAN = ["长城小标宋体", "思源宋体", "华文黑体", "隶书"];

/**
 * 实测值 → 与系统字体同形的度量，使前端公式还原实测行距。
 * 四类行实测同高，所以 hasCjkName 恒为 true（西文行、空段也按东亚行高算），hhea 三项与 win 取同值。
 * 上下分配按「多出的行距上下各一半」从实测基线反推：winAscent/em = 基线比例 − (行距比例 − win 合计)/2；
 * 前端目前只用合计值，上下分配是近似。
 */
function toMetrics(lineRatio, baselineRatio) {
  const winTotal = Math.round((lineRatio / EAST_ASIAN_LINE_FACTOR) * UNITS_PER_EM);
  const winAscent = Math.round(baselineRatio * UNITS_PER_EM - (lineRatio * UNITS_PER_EM - winTotal) / 2);
  const winDescent = winTotal - winAscent;
  return {
    unitsPerEm: UNITS_PER_EM,
    hheaAscent: winAscent,
    hheaDescent: -winDescent,
    lineGap: 0,
    winAscent,
    winDescent,
    hasCjkName: true,
  };
}

const TABLE = new Map([
  ...[...MEASURED, ...MEASURED_APPROX].map(([name, line, baseline]) => [name.toLowerCase(), toMetrics(line, baseline)]),
  ...AS_FALLBACK.map((name) => [name.toLowerCase(), null]),
]);
const EMPTY = new Map();

/**
 * 小写字体名 → 度量；值为 null 表示实测按回退字体排；表里没有的名字没量过。开关关闭时为空表。
 * enabled 只供测试覆盖，运行时一律用 MEASURED_LAYOUT_METRICS_ENABLED。
 */
export function measuredLayoutMetrics(enabled = MEASURED_LAYOUT_METRICS_ENABLED) {
  return enabled ? TABLE : EMPTY;
}

const WESTERN_SET = new Set(WESTERN_FROM_EAST_ASIAN.map((name) => name.toLowerCase()));

/** 西文字母仍由东亚回退来画的缺字体（小写名集合）；开关关闭时为空集。 */
export function measuredWesternFromEastAsian(enabled = MEASURED_LAYOUT_METRICS_ENABLED) {
  return enabled ? WESTERN_SET : new Set();
}
