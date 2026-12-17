/**
 * P7-2 抽出：聊天输入框的 `/` 技能 / `@` 同事自动补全 hook。
 *
 * 把原 `ChatView` 中两条独立的状态机（skill 菜单 / mention 菜单）合并成
 * 一个 hook：
 * - 共享 `editableRef` / `syncFromDom`；
 * - skill 菜单走本地缓存（`fetchSkillList` + `EVENT.UI.SKILLS_CHANGED`），
 *   mention 菜单走 UB `/colleagues` 模糊匹配（见 `colleagueMentions.ts`；没有 UB 服务的形态不触发）；
 * - 暴露键盘选中态、过滤后的列表、插入逻辑给上层，ChatView 只渲染下拉、组合 keyDown。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { EVENT } from "../../platform/events";
import { listenUiEvent } from "../../platform/listen";
import { scopedListen } from "../../platform/scopedListen";
import { createMentionChip, createSkillChip, placeCursorAfter } from "./chatInput";
import { SKILL_TRIGGER_CHAR, SKILL_TRIGGER_RE } from "./chatInput/skillToken";
import { fetchSkillList, type SkillBrief } from "./chatHelpers";
import { orderSkillsByPins, useSkillPins } from "./skillPins";
import { namesMatch } from "../../entities/person";
import {
  colleagueDisplayName,
  colleagueSearchNames,
  fetchColleagueList,
  type ColleagueBrief,
  type ColleagueFetchResult,
} from "./colleagueMentions";

export type { ColleagueBrief } from "./colleagueMentions";

/** 同事菜单里的状态提示：请求成功但无匹配 / 有企业上下文但请求失败。 */
export type MentionNotice = "empty" | "loadFailed";

const MENTION_TRIGGER_RE = /@([\w.-]*)$/;
/**
 * 判断 `/` / `@` 触发只看光标前这么多个字符。触发词只会在光标所在文本节点的尾部：
 * chip 之后一定是新文本节点，而技能名 / 用户名没有这么长。不再从开头克隆整棵 DOM ——
 * 长文本输入框里每敲一个键都全量克隆 + 序列化两次会明显卡顿。
 */
export const TRIGGER_LOOKBEHIND_CHARS = 128;

/** 光标前文本以（行首或空白后的）`/xxx` 结尾时返回过滤词，否则返回 null。`#` 是普通字符。 */
export function matchSkillTrigger(before: string): string | null {
  return before.match(SKILL_TRIGGER_RE)?.[1] ?? null;
}

interface UseChatAutocompleteOptions {
  editableRef: React.RefObject<HTMLDivElement | null>;
  syncFromDom: () => string;
}

export interface ChatAutocompleteHandle {
  skillFilter: string; // skill 菜单：「/」之后的过滤词（可带 mcp: 等分类前缀）
  allSkills: SkillBrief[];
  filteredSkills: SkillBrief[];
  showSkillMenu: boolean;
  setShowSkillMenu: (v: boolean) => void;
  skillMenuIdx: number;
  setSkillMenuIdx: React.Dispatch<React.SetStateAction<number>>;
  skillMenuRef: React.RefObject<HTMLDivElement | null>;
  insertSkill: (name: string) => void;

  // mention 菜单
  filteredColleagues: ColleagueBrief[];
  /** 非空时菜单显示对应提示行；个人账号（无企业上下文）始终为 null，菜单不弹。 */
  mentionNotice: MentionNotice | null;
  /** UB 返回 `truncated: true`：结果被截断，列表末尾提示输入更多字。 */
  colleaguesTruncated: boolean;
  showMentionMenu: boolean;
  setShowMentionMenu: (v: boolean) => void;
  mentionMenuIdx: number;
  setMentionMenuIdx: React.Dispatch<React.SetStateAction<number>>;
  mentionMenuRef: React.RefObject<HTMLDivElement | null>;
  insertMention: (colleague: ColleagueBrief) => void;

  // 输入触发器：在 onInput / onCompositionEnd 调用即可。
  checkTriggers: () => void;
}

const MENTION_DEBOUNCE_MS = 300;

/**
 * 选中项索引对外一律夹在当前列表长度内。
 *
 * 两个菜单的候选列表都可能在用户按过方向键之后自行变短：同事列表是 `@` 触发后
 * 防抖 300ms 才异步回填的，技能列表则会被 `SKILLS_CHANGED` 整体换掉。此时原始
 * idx 会越界，菜单里没有任何一项高亮，回车又取到 `undefined`，`insertSkill` /
 * `insertMention` 读属性直接抛异常。
 */
function clampMenuIdx(idx: number, length: number): number {
  if (length === 0) return 0;
  return Math.min(Math.max(idx, 0), length - 1);
}

/** 光标所在文本节点里、光标之前最多 {@link TRIGGER_LOOKBEHIND_CHARS} 个字符；光标不在文本节点里时为空。 */
export function textBeforeCaretTail(el: HTMLElement | null): string {
  const sel = window.getSelection();
  if (!el || !sel || !sel.rangeCount) return "";
  const range = sel.getRangeAt(0);
  const node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE || !el.contains(node)) return "";
  const offset = range.startOffset;
  return (node.textContent ?? "").slice(Math.max(0, offset - TRIGGER_LOOKBEHIND_CHARS), offset);
}

export function useChatAutocomplete({
  editableRef,
  syncFromDom,
}: UseChatAutocompleteOptions): ChatAutocompleteHandle {
  const skillMenuRef = useRef<HTMLDivElement>(null);
  const mentionMenuRef = useRef<HTMLDivElement>(null);

  const [allSkills, setAllSkills] = useState<SkillBrief[]>([]);
  const [showSkillMenu, setShowSkillMenu] = useState(false);
  const [skillFilter, setSkillFilter] = useState("");
  const [skillMenuIdx, setSkillMenuIdx] = useState(0);
  const skillRefreshSeq = useRef(0);

  const [colleagueResult, setColleagueResult] = useState<ColleagueFetchResult | null>(null);
  const [colleagueKeyword, setColleagueKeyword] = useState<string | null>(null);
  const colleagueFetchSeq = useRef(0);
  const [showMentionMenu, setShowMentionMenu] = useState(false);
  const [mentionFilter, setMentionFilter] = useState("");
  const [mentionMenuIdx, setMentionMenuIdx] = useState(0);

  const refreshSkills = useCallback(async () => {
    const sequence = ++skillRefreshSeq.current;
    const next = await fetchSkillList();
    // 挂载初读、安装事件、打开菜单可能并发；只允许最后一次请求提交，避免旧响应覆盖新列表。
    if (sequence === skillRefreshSeq.current) setAllSkills(next);
  }, []);

  useEffect(() => {
    void refreshSkills();
    const dispose = scopedListen(
      () => listenUiEvent(EVENT.UI.SKILLS_CHANGED, () => void refreshSkills()),
      "chat_autocomplete.skills_changed",
    );
    return () => {
      skillRefreshSeq.current += 1;
      dispose();
    };
  }, [refreshSkills]);

  // `/` 菜单每次打开都重读一次。即使安装发生在事件监听完成前，或 sealed 安装没有
  // skill_registry 行，用户下一次输入 `/` 也一定看到宿主当前真值。
  useEffect(() => {
    if (showSkillMenu) void refreshSkills();
  }, [refreshSkills, showSkillMenu]);

  // 先过滤再把置顶的排前面；键盘下标按这份排序后的列表算。
  const { pinned } = useSkillPins();
  const filteredSkills = useMemo(() => {
    const kw = skillFilter.toLowerCase();
    return orderSkillsByPins(
      allSkills.filter((s) => s.name.toLowerCase().includes(kw)),
      pinned,
    );
  }, [allSkills, pinned, skillFilter]);

  const filteredColleagues = useMemo(() => {
    if (colleagueResult?.status !== "ok") return [];
    return colleagueResult.items.filter((c) => namesMatch(colleagueSearchNames(c), mentionFilter));
  }, [colleagueResult, mentionFilter]);

  const mentionNotice: MentionNotice | null =
    colleagueResult?.status === "failed"
      ? "loadFailed"
      : // 新关键词的请求还在路上时，旧结果本地过滤为空不算「没有匹配」。
        colleagueResult?.status === "ok" &&
          colleagueKeyword === mentionFilter &&
          filteredColleagues.length === 0
        ? "empty"
        : null;
  const colleaguesTruncated =
    colleagueResult?.status === "ok" && colleagueResult.truncated && filteredColleagues.length > 0;

  const fetchColleagues = useCallback(async (keyword: string) => {
    const sequence = ++colleagueFetchSeq.current;
    const result = await fetchColleagueList(keyword);
    // 防抖后仍可能并发：只让最后一次请求提交，旧关键词的慢响应不覆盖新结果。
    if (sequence !== colleagueFetchSeq.current) return;
    setColleagueResult(result);
    setColleagueKeyword(keyword);
  }, []);

  const checkHashTrigger = useCallback((before: string) => {
    const filter = matchSkillTrigger(before);
    if (filter !== null) {
      setSkillFilter(filter);
      setShowSkillMenu(true);
      setSkillMenuIdx(0);
    } else {
      setShowSkillMenu(false);
    }
  }, []);

  const mentionDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkAtMentionTrigger = useCallback(
    (before: string) => {
      const atMatch = before.match(MENTION_TRIGGER_RE);
      if (atMatch) {
        setMentionFilter(atMatch[1]);
        setShowMentionMenu(true);
        setMentionMenuIdx(0);
        if (mentionDebounceRef.current) clearTimeout(mentionDebounceRef.current);
        mentionDebounceRef.current = setTimeout(
          () => fetchColleagues(atMatch[1]),
          MENTION_DEBOUNCE_MS,
        );
      } else {
        setShowMentionMenu(false);
      }
    },
    [fetchColleagues],
  );

  const checkTriggers = useCallback(() => {
    const before = textBeforeCaretTail(editableRef.current);
    checkHashTrigger(before);
    if (BUILD_CAPS.UB_SERVICES) checkAtMentionTrigger(before);
  }, [checkHashTrigger, checkAtMentionTrigger, editableRef]);

  const insertMention = useCallback(
    (colleague: ColleagueBrief) => {
      const el = editableRef.current;
      if (!el) return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;

      const range = sel.getRangeAt(0);
      const node = range.startContainer;
      const offset = range.startOffset;

      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent || "";
        const before = text.slice(0, offset);
        const atIdx = before.lastIndexOf("@");
        if (atIdx >= 0) {
          const textNode = node as Text;
          const afterText = text.slice(offset);
          textNode.textContent = before.slice(0, atIdx);
          const chip = createMentionChip(
            colleague.username,
            colleagueDisplayName(colleague),
            colleague.user_uuid,
          );
          const space = document.createTextNode(" " + afterText);
          const parent = textNode.parentNode!;
          if (textNode.textContent) {
            parent.insertBefore(chip, textNode.nextSibling);
            parent.insertBefore(space, chip.nextSibling);
          } else {
            parent.replaceChild(space, textNode);
            parent.insertBefore(chip, space);
          }
          placeCursorAfter(space);
        }
      }

      setShowMentionMenu(false);
      setMentionFilter("");
      setMentionMenuIdx(0);
      syncFromDom();
      el.focus();
    },
    [editableRef, syncFromDom],
  );

  const insertSkill = useCallback(
    (name: string) => {
      const el = editableRef.current;
      if (!el) return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;

      const range = sel.getRangeAt(0);
      const node = range.startContainer;
      const offset = range.startOffset;

      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent || "";
        const before = text.slice(0, offset);
        // 只替换真正的触发词：过滤词里没有 `/`，触发字符就在过滤词正前方。
        const filter = matchSkillTrigger(before);
        const triggerIdx =
          filter === null ? -1 : before.length - filter.length - SKILL_TRIGGER_CHAR.length;
        if (triggerIdx >= 0) {
          const textNode = node as Text;
          const afterText = text.slice(offset);
          textNode.textContent = before.slice(0, triggerIdx);
          const chip = createSkillChip(name);
          const space = document.createTextNode(" " + afterText);
          const parent = textNode.parentNode!;
          if (textNode.textContent) {
            parent.insertBefore(chip, textNode.nextSibling);
            parent.insertBefore(space, chip.nextSibling);
          } else {
            parent.replaceChild(space, textNode);
            parent.insertBefore(chip, space);
          }
          placeCursorAfter(space);
        }
      }

      setShowSkillMenu(false);
      setSkillFilter("");
      setSkillMenuIdx(0);
      syncFromDom();
      el.focus();
    },
    [editableRef, syncFromDom],
  );

  return {
    skillFilter,
    allSkills,
    filteredSkills,
    showSkillMenu,
    setShowSkillMenu,
    skillMenuIdx: clampMenuIdx(skillMenuIdx, filteredSkills.length),
    setSkillMenuIdx,
    skillMenuRef,
    insertSkill,
    filteredColleagues,
    mentionNotice,
    colleaguesTruncated,
    showMentionMenu,
    setShowMentionMenu,
    mentionMenuIdx: clampMenuIdx(mentionMenuIdx, filteredColleagues.length),
    setMentionMenuIdx,
    mentionMenuRef,
    insertMention,

    checkTriggers,
  };
}
