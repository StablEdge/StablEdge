// SE Office Worker：手写 Worker Protocol 2.0（NDJSON JSON-RPC，一行一帧）。
// stdout 只写协议帧；日志写 stderr。沙箱内只读访问本包文件；唯一可写的是宿主给的插件数据目录。
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import readline from "node:readline";

const WORKER_DIR = new URL("./", import.meta.url);
const PACKAGE_TEMPLATE_DIR = new URL("../templates/", import.meta.url);
const SPEC_MARKER = /^SPEC_JSON = None[ \t]+# @@SPEC_JSON@@[ \t]*$/m;
const DATA_DIR = process.env.STABLEDGE_PLUGIN_DATA_DIR || "";
const PINS_FILE = DATA_DIR ? path.join(DATA_DIR, "pins.json") : "";
const MINE_FILE = DATA_DIR ? path.join(DATA_DIR, "mine.json") : "";

const MAX_PINS = 3;
const MAX_MINE = 200;
const TYPES = ["word", "excel", "ppt"];
const LANGS = ["zh", "en", "ja", "ko"];
const SCENES = ["gov", "biz", "hr", "fin", "personal", "edu"];
const EXT_TYPE = { ".docx": "word", ".xlsx": "excel", ".pptx": "ppt" };
const BUILDER = {
  word: { file: "docx_builder.py", requirements: ["python-docx>=1.1"], ext: ".docx" },
  excel: { file: "xlsx_builder.py", requirements: ["openpyxl>=3.1"], ext: ".xlsx" },
  ppt: { file: "pptx_builder.py", requirements: ["python-pptx>=0.6.21"], ext: ".pptx" },
};

// 检索用的跨语言别名：场景、类型、语言名在四种语言里的叫法都算命中。
const SCENE_WORDS = {
  gov: "政府 公文 党政 机关 红头 government official 行政 公用文 官公庁 공문 행정 관공서",
  biz: "企业 办公 公司 商务 business office corporate 企業 ビジネス 社内 業務 기업 업무 회사 비즈니스",
  hr: "人事 行政 人力 资源 招聘 员工 hr human resources personnel admin staff employee 人事 労務 総務 採用 社員 인사 총무 채용 직원 근태",
  fin: "财务 会计 预算 账 金额 finance accounting budget money 経理 会計 財務 予算 재무 회계 예산 경리",
  personal: "个人 求职 personal job 個人 就活 転職 개인 취업",
  edu: "教育 学校 教学 老师 education school teacher 教育 学校 授業 교육 학교 수업",
};
const TYPE_WORDS = {
  word: "word docx doc 文档 文字 文書 ワード 문서 워드",
  excel: "excel xlsx xls 表格 电子表格 表 スプレッドシート エクセル 엑셀 표 스프레드시트",
  ppt: "ppt pptx powerpoint 演示 幻灯片 演示文稿 プレゼン スライド パワポ 프레젠테이션 슬라이드 피피티",
};
const LANG_WORDS = {
  zh: "中文 简体 汉语 chinese 中国語 중국어",
  en: "英文 英语 english 英語 영어",
  ja: "日文 日语 japanese 日本語 일본어",
  ko: "韩文 韩语 korean 韓国語 한국어",
};

let catalogCache = null;
const builderCache = new Map();

// ---------- 读写 ----------

async function loadCatalog() {
  if (!catalogCache) catalogCache = JSON.parse(await readFile(new URL("catalog.json", WORKER_DIR), "utf8"));
  return catalogCache;
}

async function loadBuilder(type) {
  if (!builderCache.has(type)) {
    const text = await readFile(new URL(`builders/${BUILDER[type].file}`, WORKER_DIR), "utf8");
    if (!SPEC_MARKER.test(text)) throw new Error(`BUILDER_BROKEN:spec marker not found in ${BUILDER[type].file}`);
    builderCache.set(type, text);
  }
  return builderCache.get(type);
}

async function readJson(file, fallback) {
  if (!file) return fallback;
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") console.error(`unreadable ${path.basename(file)}: ${error?.message ?? error}`);
    return fallback;
  }
}

async function writeJson(file, data) {
  if (!file) throw new Error("STORAGE_UNAVAILABLE:plugin data directory is not provided");
  await mkdir(DATA_DIR, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(data), "utf8");
  await rename(temp, file); // 先写临时文件再改名，进程被杀也不会留下半个文件
}

async function readMine() {
  const data = await readJson(MINE_FILE, { items: [] });
  return Array.isArray(data?.items) ? data.items.filter((item) => item && typeof item.mine_id === "string") : [];
}

// ---------- 模板条目 ----------

const str = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const localeLang = (locale) => {
  const code = String(locale ?? "").slice(0, 2).toLowerCase();
  return LANGS.includes(code) ? code : "en";
};

const CHIP_TEXT = {
  zh: {
    builtin: (t) =>
      `【引用 SE Office 模板】${t.name}（template_id: ${t.template_id}，${t.type}，语言 ${t.lang}，v${t.version}）。` +
      `随附的 ${t.filename} 是模板原件。请加载技能 plugin.com.stabledge.se-office，按「使用模板」流程：把模板复制到项目 office/ 下` +
      `（或用 Worker 的 template.script 生成），按用户这条消息的要求替换占位符、补全内容，保留模板的样式和版式。` +
      `消息里没写要求时，先问用户要写什么。`,
    mine: (t) =>
      `【引用 我的模板】${t.name}（mine_id: ${t.mine_id}，${t.type}）。模板文件在用户电脑上：${t.path}。` +
      `请加载技能 plugin.com.stabledge.se-office，复制这份文件后按用户这条消息的要求修改，不要改动原文件；` +
      `文件找不到时请用户重新附上。消息里没写要求时，先问用户要写什么。`,
  },
  en: {
    builtin: (t) =>
      `[SE Office template] ${t.name} (template_id: ${t.template_id}, ${t.type}, language ${t.lang}, v${t.version}). ` +
      `The attached ${t.filename} is the original template. Load skill plugin.com.stabledge.se-office and follow ` +
      `"Using a template": copy it into the project's office/ folder (or build it with the Worker's template.script), ` +
      `replace the placeholders and fill in content as this message asks, keeping the template's styles and layout. ` +
      `If the message gives no requirements, ask the user what to write first.`,
    mine: (t) =>
      `[My template] ${t.name} (mine_id: ${t.mine_id}, ${t.type}). The file is on the user's computer: ${t.path}. ` +
      `Load skill plugin.com.stabledge.se-office, copy the file and edit the copy as this message asks; never modify ` +
      `the original. If the file is missing, ask the user to attach it again. If no requirements are given, ask first.`,
  },
  ja: {
    builtin: (t) =>
      `【SE Office テンプレート】${t.name}（template_id: ${t.template_id}、${t.type}、言語 ${t.lang}、v${t.version}）。` +
      `添付の ${t.filename} がテンプレート原本です。スキル plugin.com.stabledge.se-office を読み込み「テンプレートの使い方」に従い、` +
      `プロジェクトの office/ にコピー（または Worker の template.script で生成）してから、このメッセージの指示どおりに` +
      `プレースホルダーを置き換え、書式とレイアウトを保ったまま内容を仕上げてください。指示がなければ先に内容を確認してください。`,
    mine: (t) =>
      `【マイテンプレート】${t.name}（mine_id: ${t.mine_id}、${t.type}）。ファイルはユーザーの PC にあります：${t.path}。` +
      `スキル plugin.com.stabledge.se-office を読み込み、コピーを作ってから指示どおりに編集してください（原本は変更しない）。` +
      `ファイルが見つからなければ再添付を依頼し、指示がなければ先に内容を確認してください。`,
  },
  ko: {
    builtin: (t) =>
      `[SE Office 템플릿] ${t.name}（template_id: ${t.template_id}, ${t.type}, 언어 ${t.lang}, v${t.version}）. ` +
      `첨부된 ${t.filename}가 템플릿 원본입니다. 스킬 plugin.com.stabledge.se-office를 불러와 「템플릿 사용」 절차에 따라 ` +
      `프로젝트의 office/ 폴더에 복사（또는 Worker의 template.script로 생성）한 뒤, 이 메시지의 요구대로 자리표시자를 바꾸고 ` +
      `내용을 채우되 서식과 레이아웃은 유지하세요. 요구 사항이 없으면 먼저 무엇을 쓸지 물어보세요.`,
    mine: (t) =>
      `[내 템플릿] ${t.name}（mine_id: ${t.mine_id}, ${t.type}）. 파일 위치（사용자 PC）: ${t.path}. ` +
      `스킬 plugin.com.stabledge.se-office를 불러와 사본을 만든 뒤 요구대로 수정하세요（원본은 수정 금지）. ` +
      `파일이 없으면 다시 첨부해 달라고 요청하고, 요구 사항이 없으면 먼저 물어보세요.`,
  },
};

function builtinChip(spec, lang) {
  return {
    chip: spec.type,
    label: spec.name.slice(0, 40),
    ref: `se-office:${spec.template_id}@${spec.version}`,
    text: CHIP_TEXT[lang].builtin(spec).slice(0, 2000),
    files: [`payload/templates/${spec.filename}`],
  };
}

function mineChip(item, lang) {
  return {
    chip: "mine",
    label: item.name.slice(0, 40),
    ref: `se-office:mine:${item.mine_id}`,
    text: CHIP_TEXT[lang].mine({ ...item, name: item.name, path: item.path }).slice(0, 2000),
  };
}

function bodyFont(spec) {
  if (spec.type === "word") {
    const normal = spec.styles.Normal;
    return normal.east_asia === normal.ascii ? `${normal.ascii} ${normal.size_pt}pt` : `${normal.east_asia} / ${normal.ascii} ${normal.size_pt}pt`;
  }
  if (spec.type === "excel") return spec.font ?? "";
  return spec.theme?.font_ea ?? "";
}

function builtinSummary(spec, lang) {
  return {
    template_id: spec.template_id,
    source: "builtin",
    type: spec.type,
    lang: spec.lang,
    scene: spec.scene,
    rec: Boolean(spec.rec),
    new: Boolean(spec.new),
    name: spec.name,
    description: spec.description,
    kw: spec.kw,
    filename: spec.filename,
    version: spec.version,
    page_size: spec.type === "ppt" ? "16:9" : spec.page?.size ?? "A4",
    font: bodyFont(spec),
    // 公开许可模板（改编自政府机构）带出处与许可；自制模板没有 origin
    origin: spec.origin
      ? { publisher: spec.origin.publisher, license: spec.origin.license, source_url: spec.origin.source_url }
      : undefined,
    chip: builtinChip(spec, lang),
  };
}

function mineSummary(item, lang) {
  return {
    template_id: `mine:${item.mine_id}`,
    mine_id: item.mine_id,
    source: "mine",
    type: item.type,
    lang: item.lang,
    scene: item.scene,
    rec: false,
    new: false,
    name: item.name,
    description: item.description,
    kw: item.kw,
    filename: path.basename(item.path),
    path: item.path,
    added_at: item.added_at,
    chip: mineChip(item, lang),
  };
}

async function allEntries(locale) {
  const lang = localeLang(locale);
  const catalog = await loadCatalog();
  const builtin = catalog.templates.map((spec) => builtinSummary(spec, lang));
  const mine = (await readMine()).map((item) => mineSummary(item, lang));
  return { builtin, mine };
}

async function findSpec(input) {
  const templateId = input?.template_id;
  if (typeof templateId !== "string" || !templateId) throw new Error("INVALID_INPUT:template_id must be a non-empty string");
  if (templateId.startsWith("mine:")) {
    throw new Error("MINE_TEMPLATE:user templates have no spec/script; copy the file at its path (see template.search or mine.list)");
  }
  const catalog = await loadCatalog();
  const spec = catalog.templates.find((item) => item.template_id === templateId);
  if (!spec) {
    const known = catalog.templates.map((item) => item.template_id).join(",");
    throw new Error(`TEMPLATE_NOT_FOUND:${templateId}; available: ${known}`);
  }
  return spec;
}

// ---------- 检索（跨语言关键词） ----------

const normalize = (text) => String(text ?? "").normalize("NFKC").toLowerCase();
const isCjk = (text) => /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text);
const splitWords = (text) => normalize(text).split(/[\s,，、;；/|·・()（）「」【】[\]]+/).filter(Boolean);

function bigrams(text) {
  const chars = [...text.replace(/\s+/g, "")];
  const grams = new Set();
  for (let index = 0; index < chars.length - 1; index += 1) grams.add(chars[index] + chars[index + 1]);
  return grams;
}

function scoreEntry(entry, tokens) {
  const name = normalize(entry.name);
  const kwWords = splitWords(entry.kw);
  const kw = kwWords.join(" ");
  const alias = normalize(`${SCENE_WORDS[entry.scene] ?? ""} ${TYPE_WORDS[entry.type] ?? ""} ${LANG_WORDS[entry.lang] ?? ""}`);
  const desc = normalize(entry.description);
  let score = 0;
  const hits = [];
  for (const token of tokens) {
    let gain = 0;
    if (name.includes(token)) gain = 6;
    else if (kwWords.includes(token)) gain = 5;
    else if (kw.includes(token)) gain = 4;
    else if (alias.split(" ").includes(token)) gain = 3;
    const inDesc = desc.includes(token);
    if (gain < 5 && token.length >= 3) {
      // 长词里包含某个关键词（「季度工作汇报材料」含「汇报」）
      const inner = [...new Set([...kwWords, ...splitWords(name)])].filter((word) => word.length >= 2 && token.includes(word));
      if (inner.length) {
        // 关键词把整个查询词都覆盖了（「季度汇报」=「季度」+「汇报」）比只覆盖一部分更相关
        const covered = new Set();
        for (const word of inner) {
          let at = token.indexOf(word);
          while (at >= 0) {
            for (let index = at; index < at + word.length; index += 1) covered.add(index);
            at = token.indexOf(word, at + 1);
          }
        }
        gain = Math.max(gain, covered.size >= token.length ? 5 : 3 + Math.min(1, inner.length - 1));
      } else if (!gain && isCjk(token)) {
        const grams = bigrams(token);
        const pool = bigrams(`${name}${kw.replace(/ /g, "")}`);
        const overlap = [...grams].filter((gram) => pool.has(gram)).length;
        if (grams.size && overlap / grams.size >= 0.5) gain = 2;
      }
    }
    // 说明里原样出现：单独命中算 2 分，和其他命中叠加时 +1 作为同分时的区分
    if (inDesc) gain = gain ? gain + 1 : 2;
    if (gain) {
      score += gain;
      hits.push(token);
    }
  }
  return { score, hits };
}

function filterEntries(entries, input) {
  return entries.filter((entry) => {
    if (input.type && input.type !== "all" && entry.type !== input.type) return false;
    if (input.lang && input.lang !== "all" && entry.lang !== input.lang) return false;
    if (input.scene && input.scene !== "all") {
      if (input.scene === "mine") return entry.source === "mine";
      if (entry.scene !== input.scene) return false;
    }
    return true;
  });
}

function checkEnum(value, allowed, field) {
  if (value === undefined || value === null || value === "" || value === "all") return;
  if (!allowed.includes(value)) throw new Error(`INVALID_INPUT:${field} must be one of ${["all", ...allowed].join(",")}`);
}

const brief = (entry) => ({
  template_id: entry.template_id,
  source: entry.source,
  name: entry.name,
  type: entry.type,
  lang: entry.lang,
  scene: entry.scene,
  description: entry.description,
  ...(entry.source === "mine" ? { path: entry.path } : { filename: entry.filename, version: entry.version }),
  ...(entry.origin ? { origin: entry.origin } : {}),
});

// ---------- 固定（示例卡） ----------

async function readPins(known) {
  const data = await readJson(PINS_FILE, { pinned: [] });
  return (Array.isArray(data?.pinned) ? data.pinned : []).filter((id) => known.has(id)).slice(0, MAX_PINS);
}

const CARD_TEXT = {
  zh: { label: (name) => `用「${name}」写文档`, view: "预览" },
  en: { label: (name) => `Write with “${name}”`, view: "Preview" },
  ja: { label: (name) => `「${name}」で作成`, view: "プレビュー" },
  ko: { label: (name) => `‘${name}’ 템플릿으로 작성`, view: "미리보기" },
};

function trimLabel(text) {
  return [...text].length > 40 ? `${[...text].slice(0, 39).join("")}…` : text;
}

function pinCard(entry, index, lang) {
  const card = {
    id: `pin-${entry.template_id.replace(":", "-")}`,
    label: trimLabel(CARD_TEXT[lang].label(entry.name)),
    action: "invoke",
    worker: "main",
    method: "starter.insert",
    priority: 50 - index,
    view: { workspace: "main", label: CARD_TEXT[lang].view, ref: entry.template_id, size: { width: 480, height: 640 } },
  };
  card.background =
    entry.source === "builtin"
      ? {
          light: { image: `payload/resources/cards/${entry.template_id}-light.webp` },
          dark: { image: `payload/resources/cards/${entry.template_id}-dark.webp` },
          position: "right",
        }
      : { light: { gradient: { angle: 135, stops: ["#EEF3FA", "#D5E2F4"] } }, dark: { gradient: { angle: 135, stops: ["#1B2A44", "#243B63"] } } };
  return card;
}

async function pinnedEntries(locale) {
  const { builtin, mine } = await allEntries(locale);
  const byId = new Map([...builtin, ...mine].map((entry) => [entry.template_id, entry]));
  const pinned = await readPins(new Set(byId.keys()));
  return { pinned, entries: pinned.map((id) => byId.get(id)), byId };
}

// ---------- 方法 ----------

const OPERATIONS = {
  // 动态示例卡（starter_provider）：宿主后台调，1.5 秒超时；只返回 { cards }。
  async "starter.list"(input) {
    const lang = localeLang(input?.locale);
    const { entries } = await pinnedEntries(input?.locale);
    return { cards: entries.map((entry, index) => pinCard(entry, index, lang)) };
  },

  // 固定卡被点击：把对应模板的包裹放进输入框（不发送）。返回值直接是 { insert }。
  async "starter.insert"(input) {
    const cardId = typeof input?.card_id === "string" ? input.card_id : "";
    const { entries } = await pinnedEntries(input?.locale);
    const entry = entries.find((item) => `pin-${item.template_id.replace(":", "-")}` === cardId);
    if (!entry) throw new Error(`CARD_NOT_FOUND:${cardId}`);
    return { insert: entry.chip };
  },

  // 静态示例卡：打开模板中心窗口。
  async "starter.open_gallery"() {
    return { opens: { kind: "window", id: "gallery" } };
  },

  // 模板列表（界面用；Agent 也可以调）。可按 type / lang / scene 过滤；scene=mine 只看我的模板。
  async "template.list"(input) {
    const options = input ?? {};
    checkEnum(options.type, TYPES, "type");
    checkEnum(options.lang, LANGS, "lang");
    checkEnum(options.scene, [...SCENES, "mine"], "scene");
    const { builtin, mine } = await allEntries(options.locale);
    const catalog = await loadCatalog();
    return {
      catalog_version: catalog.catalog_version,
      templates: filterEntries([...builtin, ...mine], options),
      mine_count: mine.length,
    };
  },

  // Agent 检索入口：用户在对话里描述需求时先调它。关键词跨语言（「会议纪要」也能命中 Meeting Minutes / 議事録 / 회의록）。
  async "template.search"(input) {
    const options = input ?? {};
    checkEnum(options.type, TYPES, "type");
    checkEnum(options.lang, LANGS, "lang");
    checkEnum(options.scene, [...SCENES, "mine"], "scene");
    const query = typeof options.query === "string" ? options.query.slice(0, 200) : "";
    const limit = Math.min(Math.max(Number(options.limit) || 5, 1), 50);
    const { builtin, mine } = await allEntries(options.locale);
    const pool = filterEntries([...mine, ...builtin], options);
    const tokens = [...new Set(splitWords(query))];
    const ranked = pool
      .map((entry) => ({ entry, ...scoreEntry(entry, tokens) }))
      .filter((item) => !tokens.length || item.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          Number(b.entry.source === "mine") - Number(a.entry.source === "mine") ||
          Number(Boolean(b.entry.rec)) - Number(Boolean(a.entry.rec)),
      );
    if (ranked.length) {
      return {
        matched: true,
        query,
        results: ranked.slice(0, limit).map((item) => ({ ...brief(item.entry), score: item.score, matched_terms: item.hits })),
        total: ranked.length,
        next: "builtin: template.script or template.spec with template_id; mine: copy the file at path",
      };
    }
    // 没有命中：给出同类型/同语言里最接近的几个，由 Agent 选一个改，并向用户说明。
    const closest = filterEntries([...mine, ...builtin], { type: options.type, lang: options.lang })
      .sort((a, b) => Number(b.rec) - Number(a.rec))
      .slice(0, limit)
      .map(brief);
    return {
      matched: false,
      query,
      results: [],
      closest,
      advice: "No template matches. Pick the closest one (same type/language/scene), adapt its structure, and tell the user it was adapted from that template.",
    };
  },

  async "template.spec"(input) {
    const spec = await findSpec(input);
    const catalog = await loadCatalog();
    return { spec_notes: catalog.spec_notes[spec.type], spec };
  },

  // 自包含的 Python 生成脚本：写到本地执行即得与包内一致的文件（比 base64 小得多）。
  async "template.script"(input) {
    const spec = await findSpec(input);
    const builder = BUILDER[spec.type];
    const json = JSON.stringify(spec);
    if (json.includes("'''")) throw new Error("BUILDER_BROKEN:spec contains triple quotes");
    const script = (await loadBuilder(spec.type)).replace(SPEC_MARKER, () => `SPEC_JSON = r'''${json}'''`);
    return {
      template_id: spec.template_id,
      type: spec.type,
      version: spec.version,
      filename: spec.filename,
      script_filename: `build_${spec.template_id.replace(/-/g, "_")}.py`,
      requirements: builder.requirements,
      usage: `python <script_filename> <output${builder.ext}> [--force]`,
      script,
    };
  },

  // 原始文件字节（base64）：给界面「保存副本」用；Agent 用 template.script。
  async "template.file"(input) {
    const spec = await findSpec(input);
    const bytes = await readFile(new URL(spec.filename, PACKAGE_TEMPLATE_DIR));
    return {
      template_id: spec.template_id,
      filename: spec.filename,
      size_bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      base64: bytes.toString("base64"),
    };
  },

  // ---------- 我的模板：由 Agent 登记（用户在对话里附上文件，Agent 存到项目里再登记路径） ----------
  async "mine.list"(input) {
    const lang = localeLang(input?.locale);
    return { items: (await readMine()).map((item) => mineSummary(item, lang)), max: MAX_MINE, available: Boolean(MINE_FILE) };
  },

  async "mine.add"(input) {
    const name = str(input?.name, 40);
    const filePath = str(input?.path, 1000);
    if (!name) throw new Error("INVALID_INPUT:name is required (≤40 chars)");
    if (!filePath || !path.isAbsolute(filePath)) throw new Error("INVALID_INPUT:path must be an absolute path to the saved template file");
    const ext = path.extname(filePath).toLowerCase();
    const type = EXT_TYPE[ext];
    if (!type) throw new Error("INVALID_INPUT:path must end with .docx, .xlsx or .pptx");
    // 同一路径再次登记 = 更新；没给的字段沿用旧值
    const items = await readMine();
    const existing = items.find((item) => item.path.toLowerCase() === filePath.toLowerCase());
    const lang = input?.lang ?? existing?.lang ?? "zh";
    const scene = input?.scene ?? existing?.scene ?? "biz";
    checkEnum(lang, LANGS, "lang");
    checkEnum(scene, SCENES, "scene");
    if (!existing && items.length >= MAX_MINE) throw new Error(`MINE_LIMIT:at most ${MAX_MINE} templates`);
    const record = {
      mine_id: existing?.mine_id ?? randomUUID().replace(/-/g, "").slice(0, 12),
      name,
      path: filePath,
      type,
      lang: lang === "all" ? "zh" : lang,
      scene: scene === "all" ? "biz" : scene,
      description: input?.description === undefined ? existing?.description ?? "" : str(input.description, 200),
      kw: input?.kw === undefined ? existing?.kw ?? "" : str(input.kw, 300),
      added_at: existing?.added_at ?? Date.now(),
      updated_at: Date.now(),
    };
    const next = existing ? items.map((item) => (item === existing ? record : item)) : [record, ...items];
    await writeJson(MINE_FILE, { items: next });
    return { item: mineSummary(record, localeLang(input?.locale)), updated: Boolean(existing) };
  },

  async "mine.remove"(input) {
    const mineId = str(input?.mine_id, 64).replace(/^mine:/, "");
    const items = await readMine();
    const next = items.filter((item) => item.mine_id !== mineId);
    if (next.length === items.length) throw new Error(`MINE_NOT_FOUND:${mineId}`);
    await writeJson(MINE_FILE, { items: next });
    const pins = await readJson(PINS_FILE, { pinned: [] });
    if (Array.isArray(pins?.pinned) && pins.pinned.includes(`mine:${mineId}`)) {
      await writeJson(PINS_FILE, { pinned: pins.pinned.filter((id) => id !== `mine:${mineId}`), updated_at: Date.now() });
    }
    return { removed: mineId, note: "only the registration was removed; the file itself was not touched" };
  },

  // ---------- 固定 ----------
  async "pins.get"() {
    const { pinned } = await pinnedEntries("en");
    return { pinned, max: MAX_PINS, available: Boolean(PINS_FILE) };
  },

  async "pins.set"(input) {
    const ids = input?.template_ids;
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
      throw new Error("INVALID_INPUT:template_ids must be an array of strings");
    }
    const unique = [...new Set(ids)];
    if (unique.length > MAX_PINS) throw new Error(`PINS_LIMIT:at most ${MAX_PINS} templates can be pinned`);
    const { byId } = await pinnedEntries("en");
    const unknown = unique.filter((id) => !byId.has(id));
    if (unknown.length) throw new Error(`TEMPLATE_NOT_FOUND:${unknown.join(",")}`);
    await writeJson(PINS_FILE, { pinned: unique, updated_at: Date.now() });
    return { pinned: unique, max: MAX_PINS, available: true };
  },
};

// ---------- 协议 ----------

const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

lines.on("line", async (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    console.error("ignored a frame that is not JSON");
    return;
  }
  if (request.id === undefined || request.id === null) return;
  const reply = (result) => send({ jsonrpc: "2.0", id: request.id, result });
  const fail = (code, message) => send({ jsonrpc: "2.0", id: request.id, error: { code, message } });
  try {
    if (request.method === "worker.initialize") {
      reply({
        protocol_version: "2.0",
        plugin_id: request.params.plugin_id,
        worker_id: request.params.worker_id,
        methods: Object.keys(OPERATIONS).sort(),
        features: [],
        runtime_version: process.version,
      });
    } else if (request.method === "worker.health") {
      reply({ status: "ready" });
    } else if (request.method === "worker.invoke") {
      const operation = OPERATIONS[request.params?.operation];
      if (!operation) {
        fail(-32601, `UNKNOWN_OPERATION:${request.params?.operation}`);
        return;
      }
      reply({ output: await operation(request.params.input ?? null) });
    } else {
      fail(-32601, "METHOD_NOT_FOUND");
    }
  } catch (error) {
    console.error(String(error?.stack ?? error));
    fail(-32000, String(error?.message ?? error).slice(0, 300));
  }
});
