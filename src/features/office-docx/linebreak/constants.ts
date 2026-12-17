/**
 * 自算断行引擎（乙路线）的常量。规则全部来自 WPS 实测（office-worker/probes/fidelity/gen/samples_rules2b.py
 * r1–r10，每条至少 2 种字体 × 2 种字号），出处见各常量注释。
 */

/** 集中开关：false 时所有段落整体退回浏览器断行（旧 DOM，逐字一致）。 */
export const DOCX_LINE_ENGINE_ENABLED = true;

/** Word zh-CN 缺省禁则：不能出现在行首的字符。 */
export const LB_NO_START_CHARS =
  "!%),.:;?]}¢°·’”…‰′″›℃∶、。〃〉》」』】〕〗〞︶︺︾﹀﹄﹚﹜﹞！＂％＇），．：；？］｝～￠";
/** Word zh-CN 缺省禁则：不能出现在行尾的字符。 */
export const LB_NO_END_CHARS = "$([{£¥·‘“〈《「『【〔〖（．［｛￡￥";
/** kinsoku=0 时仍保留的最小禁则（WPS 实测：逗号句号顿号不到行首、开括号开引号不在行尾）。 */
export const LB_WEAK_NO_START_CHARS = "，。、";
export const LB_WEAK_NO_END_CHARS = "（“";

/** 全角闭类标点（空白在右半）与开类标点（空白在左半）：相邻标点挤压按此分类。 */
export const LB_CLOSE_CHARS = "，。、；：？！）》」』】〕〗〉”’";
export const LB_OPEN_CHARS = "（《「『【〔〖〈“‘";
/** 能悬挂 / 能做行内挤压的闭类标点（r5：“？”不悬挂不挤）。 */
export const LB_HANG_CHARS = "，。、；：！）》」』】〕〗〉”’";
/** 弯引号：落在全角区间外，按西文槽位排（hint=eastAsia 时归东亚）。 */
export const LB_CURLY_QUOTES = "“”‘’";
/** w:hint="eastAsia" 时归东亚槽位的歧义字符。 */
export const LB_HINT_EAST_ASIAN_CHARS = "“”‘’·§°×№—…";
/** 两端对齐（非末行撑满）的 w:jc 取值；distribute 末行也撑满。与 docxRenderStyles.textAlignValue 一致。 */
export const LB_JUSTIFIED_ALIGNS: readonly string[] = ["both", "distribute"];
export const LB_DISTRIBUTE_ALIGN = "distribute";
/** 不能逐字量宽的字符：组合附加符（含变体选择符，均属 \p{M}）、ZWNJ / ZWJ。 */
export const LB_CLUSTER_CHAR_RE = /\p{M}|\u200C|\u200D/u;
/**
 * 西文词里允许在其后断行的 ASCII 字符：只有连字符。/ // . 后不断（r12：宋体仿宋 × 10.5 / 16pt × 两端 / 左对齐；
 * 全语料 WPS 0 处、改前我方 7 处在 / 后断，如 w_828635c2 p4 整个 URL 被 WPS 推到下一行）。
 */
export const LB_BREAK_AFTER_ASCII = "-";
/**
 * 不拆词的西文字母：除 ASCII 外，拉丁（带重音）、西里尔、希腊字母同样只在空格 / 连字符后断行（y25：西 / 法 / 德 /
 * 波兰 / 俄 / 希腊文 × TNR / Calibri × 10.5 / 16pt × 5 种行宽 × compat12 en-US / compat15 zh-CN，WPS 501 个行首
 * 0 处落在词中）。西班牙文的「¿ ¡」后面同样不断（同一组样例）。其余非全角字符两侧照旧可断（全语料 WPS 有
 * ×|×、—|—、≥|3 的行首；假名不是全角区间，也靠这条断）。
 */
export const LB_WORD_LETTER_RE = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}¿¡]/u;
/** 词中的撇号（l’école、don’t）：前后都是西文字母时它后面不断行（y25 法文样例，WPS 0 处）。 */
export const LB_APOSTROPHE = "’";

/** 中西文自动间距（autoSpaceDE/DN）：0.25em，记在左字上；什么时候可压见 LB_LATIN_GLUE_SHRINK / LB_SQUEEZE_GLUE_RATIO。 */
export const LB_AUTOSPACE_EM = 0.25;
/** 相邻全角标点挤压：压掉半个字；两字所在 run 都开了 w:kern 才做（r16 / r17）。 */
export const LB_ADJACENT_SQUEEZE_EM = 0.5;
/** 每个可挤标点最多挤 0.5em；宽度已不足 0.75em 的（被相邻挤压过）不再挤。 */
export const LB_PUNCT_CAP_EM = 0.5;
export const LB_SQUEEZABLE_MIN_EM = 0.75;
/** compat ≤ 14：每行挤压总量 ≤ 0.5em（r6 / r8）；放不下的字前面是开引号时不受此限（r13，见 squeezeAllowed）。 */
export const LB_COMPAT14_LINE_CAP_EM = 0.5;
/** compat ≥ 15 两端对齐：d·N ≤ 34·k·L（r5–r7，714 个观测 2 个边界违例；机理未查清，只有拟合判据）。 */
export const LB_SQUEEZE_RATIO = 34;
/**
 * 同上，行内每 em 中西文间距在 N 里折合的字数（r17：k=2 × 1–3 组“12”× 宋体仿宋 × 10.5 / 16pt，
 * 可行区间每组 0.5em 折 14.3–15 字；r15 k=1–3 与之一致；拟合值，机理未查清）。
 */
export const LB_SQUEEZE_GLUE_WEIGHT = 29.5;
/**
 * 两端对齐段落里放不下的西文词（前面是半角空格）：WPS 压缩本行半角空格把整词拉回本行，左对齐不压（y18）。
 * 两条都满足才拉回（y19 TNR / Calibri / Courier New × 10.5 / 16pt；只在 compat ≥ 15 + compressPunctuation 下实测过）：
 * 1. 每个空格最多压掉自身宽度的 1/4。Courier New（没有字偶间距）正好压 0.25 的两段：10.5pt 右缩进取整后缺口比
 *    0.25 × 空格总宽多 0.025pt，WPS 不拉回；16pt 少 0.024pt，WPS 拉回。TNR / Calibri 以前量到的 0.28–0.29 是没算
 *    字偶间距（y28）造成的。
 * 2. 拉回后每个空格的压缩量 ≤ 推走后每个空格拉伸量的一半（末词 of：Courier New 接受到超出 0.52 × 词宽、TNR 到
 *    0.44，两者按这条算的界线都落在实测区间里；旧判据「缺口 ≤ 0.45 × 词宽」对 Courier New 不成立）。
 *    推走后本行没有空格可拉伸时（y20：汉字后面的西文词）没有量过这一条，沿用「缺口 ≤ 0.45 × 词宽」。
 */
export const LB_SPACE_SHRINK_RATIO = 0.25;
export const LB_SPACE_SHRINK_COST = 2;
export const LB_SPACE_SHRINK_WORD_RATIO = 0.45;
/**
 * 同一情形下本行可挤标点（各自 cap）与中西文间距也参与压缩：间距可压比例（y20：k 个逗号 × g 个间距 ×
 * TNR+宋体 / Calibri+等线 × 10.5 / 16pt，16 组的可行区间一致为 [0.5, 0.6)，取中点 0.55，避开量字取整正落在
 * 边界上）。放不下的是汉字时（y38：行内只有间距、没有可挤标点，1–3 组「12」与段首「1.5…3」× 宋体仿宋 × 10.5 / 16pt ×
 * 两端 / 左对齐 × run 写不写 kern）：
 * - compat ≤ 14（不看对齐）：每处间距可压一半（可行区间 [0.45, 0.6)，与上面同一个比例），连同标点挤压一行合计仍
 *   ≤ 0.5em（LB_COMPAT14_LINE_CAP_EM）。r15 行内有标点时量到的「与没有间距时相同」就是这条 0.5em 上限。
 * - compat ≥ 15 两端对齐：行内没有可挤标点时 d ≤ 间距可压量且 d·N ≤ LB_SQUEEZE_GLUE_RATIO·间距 em·L（N、L 同
 *   LB_SQUEEZE_RATIO）；有可挤标点时间距不让出更多容量（r15 / r17）。
 */
export const LB_LATIN_GLUE_SHRINK = 0.55;
/**
 * compat ≥ 15 行内只有中西文间距时的拟合判据系数（y38_glue_c15：216 个两端对齐观测，其中 128 个缺口在间距
 * 可压量以内，可行区间 [19.2, 22.1)，取中；机理未查清，与 LB_SQUEEZE_RATIO 同属拟合）。
 */
export const LB_SQUEEZE_GLUE_RATIO = 20.5;
/** compat ≥ 15 起悬挂 / 压缩 / 挤压只在两端（分散）对齐段落里做（r1）。 */
export const LB_COMPAT_JUSTIFIED_ONLY = 15;
/** settings.xml 没写 compatibilityMode 时 Word 按 12（Word 2007）处理。 */
export const LB_DEFAULT_COMPAT_MODE = 12;
/** 无粗体字面的东亚字体加粗：WPS 步进 ×(1+1/256)（r10：10.5/16/22/36pt × 宋体/黑体/仿宋）。 */
export const LB_SYNTH_BOLD_SCALE = 1 + 1 / 256;
/**
 * 合成粗体每个字加宽 1 个字体设计单位（em / unitsPerEm）：r10 的 1/256 就是 upm 256 字体的 1 个单位；
 * y22 里 upm 1000（Noto Serif SC 可变字体、Noto Sans SC Medium、Source Han Serif SC Heavy）与 upm 2048
 * （等线 Light、微软雅黑 Light）× 10.5 / 16pt × 每行 10 / 20 / 30 字都只加宽 1 个单位（1/256 em 的假设被排除）。
 * 字体度量缺 unitsPerEm（老 worker）时退回 LB_SYNTH_BOLD_SCALE。
 */
export const LB_SYNTH_BOLD_UNITS = 1;
/** 字符间距 w:spacing（twips）：WPS 实际步进增量为 2 × val / 20 pt（r2，机理未查清）。 */
export const LB_RUN_SPACING_FACTOR = 2;
/**
 * 字符缩放（w:w）在字体设计单位上向下取整（y50，见 paragraphChars.scaledAdvance）：乘倍数后加 EPS 再取整，
 * 256 × 1.5 这类整数结果不被浮点误差砍掉 1。
 */
export const LB_SCALE_UNIT_EPS = 1e-6;
/**
 * 行尾标点悬挂只在 run 的东亚语言（w:lang/@w:eastAsia）是东亚语言时生效：en-US 时 overflowPunct 不起作用，
 * 标点挤压照常（r11：compat 14 / 15 × zh-CN / ja-JP / en-US × 宋体仿宋 × 10.5 / 16pt）。没写语言时照旧悬挂。
 * ko 未实测，按东亚语言处理。
 */
export const LB_HANG_LANG_RE = /^(zh|ja|ko)\b/i;
/**
 * 行尾可整个超出版心的半角标点：它前面的内容放得下、它后面能断行时，放不下的这一个标点留在本行（只限一个，
 * 「.)」的「.」放不下就整词推走）。与全角标点悬挂的区别：不看 run 的东亚语言（en-US / zh-CN 相同）、不看
 * useAltKinsokuLineBreakRules、「?」也算；段落 overflowPunct=0 时不做；compat ≥ 15 同样只在两端对齐段落里做。
 * y26（纯西文行，compat 12 / 14 / 15 × en-US / zh-CN × 压缩 / 不压缩，TNR / Calibri × 10.5 / 16pt）、
 * y27（「}」、useAltKinsoku 对照；汉字行行尾的半角标点，宋体 / 仿宋 × 10.5 / 16pt × 左 / 两端对齐）。
 * 实测不超出的：% … - 与 en-US 下的弯引号。半角引号 ' " 未测，不列入。
 */
export const LB_ASCII_HANG_CHARS = ".,;:!?)]}";
/** 字符网格增量单位：charSpace / 4096 pt（r3，不取整）。 */
export const LB_CHAR_SPACE_UNIT = 4096;
/** 制表符与文字换行（w:br / w:cr）：不量宽，宽度由断行器按制表位 / 强制换行结算（y15 / y16）。 */
export const LB_TAB_CHAR = "\t";
export const LB_NEWLINE_CHAR = "\n";
/**
 * 文档没写 w:defaultTabStop 时的缺省制表位间隔（twips）：Word 缺省 720（0.5 英寸）。
 * 未在 WPS 实测（语料与样例都写了 defaultTabStop），沿用旧 DOM 的定宽 tab 同一取值。
 */
export const LB_DEFAULT_TAB_STOP_TWIPS = 720;

/** 断行比较的容差（px）。 */
export const LB_EPS_PX = 0.01;

/** 量字：同一字符重复若干次量总宽，提高 LayoutUnit（1/64 px）下的精度。 */
export const LB_MEASURE_REPEAT = 8;
/**
 * 量设计步进用的字号（px）：字号够大时浏览器不再把步进取整，量到的宽度 ÷ 字号 = 字体设计宽度（每 1px 字号的 px 数）。
 * 字体在小字号带点阵 / 提示表时，浏览器把步进取整到整像素：宋体 11pt 一个汉字 15px（设计宽度 14.667px），
 * 新宋体 16px，9.5 / 10 / 11.5 / 12.5 / 13pt 同理，Cambria 西文 10 / 11.5 / 12 / 13pt、宋体西文 10 / 11 / 11.5 / 13pt 也是。
 * WPS 一律按设计宽度排（y32_snap_advance：宋体 / 新宋体 × 9.5–13pt 七个字号 × 6 档可用宽，84 段每行字数全部等于
 * ⌊可用宽 ÷ 字号⌋，其中 58 段按整像素步进算会差 1–4 个字；宋体加粗、Cambria / 宋体西文段同样只在取整的字号上不一致）。
 */
export const LB_DESIGN_MEASURE_PX = 1024;
/**
 * 浏览器步进与设计宽度相差超过这个值（px）且步进是整数个像素，才算「被取整」、断行改用设计宽度。
 * 不取整的字体两者相差 ≤ 0.02px（宋体 / 新宋体 / 黑体 / 仿宋 / 楷体 / 微软雅黑 / 等线 / Times New Roman / Calibri / Cambria /
 * Arial / Courier New × 常规 / 粗 × 5–28pt 逐字比过）；取整的多数差 0.3px 以上，个别字只差 0.02–0.05px（改不改都一样）。
 * 只认「整数个像素」是为了不动按字号换字形的可变字体（它们的步进本来就不随字号等比）。
 */
export const LB_SNAP_MIN_DIFF_PX = 0.02;
/** 自检：DOM 行右沿超出可用宽度多少 px 算“计算行 ≠ DOM 行”。 */
export const LB_SELF_CHECK_TOLERANCE_PX = 0.5;

/** 段落退回浏览器断行的原因（data-docx-line-engine 的取值，供对照台统计各特性占比）。 */
export const LB_FALLBACK = {
  DISABLED: "off:disabled",
  EDITING: "off:editing",
  NESTED: "off:nested",
  NO_WIDTH: "off:no-width",
  TAB: "off:tab",
  NEWLINE: "off:newline",
  IMAGE: "off:image",
  COMPLEX_SCRIPT: "off:complex-script",
  /** 组合字符 / 连接符 / 变体选择符：逐字量宽与成簇排版不等。 */
  CLUSTER: "off:cluster",
  /** 四周型浮动图片：文字绕排改变行宽。 */
  FLOAT: "off:float",
  UNMEASURABLE: "off:unmeasurable",
} as const;
export type DocxLineFallback = (typeof LB_FALLBACK)[keyof typeof LB_FALLBACK];
export const LB_ENGINE_ON = "on";
