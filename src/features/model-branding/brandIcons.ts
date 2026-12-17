/**
 * 目录品牌 id（P-013，MH 对齐稿 §2.2 的稳定小写 id）→ 图标原始 SVG。
 *
 * 这是素材表，不参与任何业务判断：品牌归属只看目录下发的 `brand`，不按 model_key 猜。
 * 它是 check:model-vendor-literals 允许出现品牌名的位置之一，新增品牌只在这里加一行。
 * 以原始文本内联 SVG（而非 URL），这样可把 fill 改成 currentColor、直接渲染矢量路径，
 * 避免 mask 方案下的内在尺寸 / 加载问题导致的白块。图标来源与许可证见 src/assets/llm-icons/SOURCES.md。
 */
import claudeRaw from "../../assets/llm-icons/claude.svg?raw";
import deepseekRaw from "../../assets/llm-icons/deepseek.svg?raw";
import kimiRaw from "../../assets/llm-icons/kimi.svg?raw";
import openaiRaw from "../../assets/llm-icons/openai.svg?raw";
import qwenRaw from "../../assets/llm-icons/qwen.svg?raw";
import doubaoRaw from "../../assets/llm-icons/doubao.svg?raw";
import minimaxRaw from "../../assets/llm-icons/minimax.svg?raw";
import zaiRaw from "../../assets/llm-icons/zai.svg?raw";
import xiaomiRaw from "../../assets/llm-icons/xiaomi.svg?raw";
import hunyuanRaw from "../../assets/llm-icons/hunyuan.svg?raw";
import geminiRaw from "../../assets/llm-icons/gemini.svg?raw";

export const BRAND_ICON_BY_ID: ReadonlyMap<string, string> = new Map([
  ["claude", claudeRaw],
  ["gpt", openaiRaw],
  ["deepseek", deepseekRaw],
  ["kimi", kimiRaw],
  ["qwen", qwenRaw],
  ["doubao", doubaoRaw],
  ["minimax", minimaxRaw],
  ["glm", zaiRaw],
  ["hunyuan", hunyuanRaw],
  ["gemini", geminiRaw],
  // MiMo 用小米公司标；id 已请 MH 按此下发。
  ["mimo", xiaomiRaw],
]);
