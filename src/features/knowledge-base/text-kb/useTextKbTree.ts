/** 文本知识库左侧树的数据与展开状态：入口 → 知识库 → 文档 → 章节。 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  listStorageFolders,
  type StorageFolderEntry,
  type StorageObject,
} from "../../../api/storageApi";
import { getDocumentMarkdown } from "../../../api/storageDocumentContent";
import { logger } from "../../../platform/log";
import { authManager } from "../../../api/auth";
import { extractOutline, type OutlineEntry } from "./documentOutline";
import {
  findTextKbContainer,
  isNativeDocument,
  listKbDocuments,
  listKnowledgeBases,
  loadIndexInfo,
  type IndexInfo,
  type KbDocumentList,
} from "./textKbData";

/** 文本知识库的三个入口（功力包选知识库成员时也按它们列）。 */
export const ENTRY_CODES = [
  "personal_knowledge",
  "department_knowledge",
  "company_knowledge",
] as const;
const DEFAULT_ENTRY_CODE = "personal_knowledge";
const PERSONAL_ENTRY_CODES: readonly string[] = [DEFAULT_ENTRY_CODE];

/** 可列的入口：个人账号（Q-305）只有个人知识库，企业 / 部门分区即使服务端给了也不列。 */
export function textKbEntryCodes(): readonly string[] {
  return authManager.isPersonalSession?.() ? PERSONAL_ENTRY_CODES : ENTRY_CODES;
}

export interface TextKbSelection {
  kb: StorageObject;
  doc: StorageObject;
  /** 打开后滚动到第几个标题；null 表示从头阅读。 */
  headingIndex: number | null;
  /** 每次选择递增，保证重复点击同一章节也会再次滚动。 */
  nonce: number;
}

function toggled(set: Set<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function useTextKbTree(onError: (error: unknown) => void) {
  const [entries, setEntries] = useState<StorageFolderEntry[]>([]);
  const [entry, setEntry] = useState<StorageFolderEntry | null>(null);
  const [containerUuid, setContainerUuid] = useState<string | null>(null);
  const [kbs, setKbs] = useState<StorageObject[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedKbs, setExpandedKbs] = useState<Set<string>>(() => new Set());
  const [expandedDocs, setExpandedDocs] = useState<Set<string>>(() => new Set());
  const [docsByKb, setDocsByKb] = useState<Map<string, KbDocumentList>>(() => new Map());
  const [indexInfo, setIndexInfo] = useState<Map<string, IndexInfo>>(() => new Map());
  const [outlines, setOutlines] = useState<Map<string, OutlineEntry[]>>(() => new Map());
  const [selection, setSelection] = useState<TextKbSelection | null>(null);
  const markdownCache = useRef(new Map<string, string>());
  const entrySeq = useRef(0);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const report = useCallback((scope: string, error: unknown) => {
    logger.error(`[TextKb] ${scope} failed`, error);
    onErrorRef.current(error);
  }, []);

  useEffect(() => {
    let cancelled = false;
    listStorageFolders()
      .then((roots) => {
        if (cancelled) return;
        const codes = textKbEntryCodes();
        const usable = roots.filter((root) => codes.includes(root.folder_code));
        setEntries(usable);
        setEntry(
          usable.find((root) => root.folder_code === DEFAULT_ENTRY_CODE) ?? usable[0] ?? null,
        );
        if (usable.length === 0) setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoading(false);
        report("load entries", error);
      });
    return () => {
      cancelled = true;
    };
  }, [report]);

  const loadKbs = useCallback(
    async (target: StorageFolderEntry) => {
      const seq = ++entrySeq.current;
      setLoading(true);
      try {
        const container = await findTextKbContainer(target.uuid);
        const list = container ? await listKnowledgeBases(container.uuid) : [];
        if (seq !== entrySeq.current) return;
        setContainerUuid(container?.uuid ?? null);
        setKbs(list);
      } catch (error) {
        if (seq === entrySeq.current) report("load knowledge bases", error);
      } finally {
        if (seq === entrySeq.current) setLoading(false);
      }
    },
    [report],
  );

  useEffect(() => {
    if (!entry) return;
    setSelection(null);
    setExpandedKbs(new Set());
    setExpandedDocs(new Set());
    setDocsByKb(new Map());
    void loadKbs(entry);
  }, [entry, loadKbs]);

  const loadDocs = useCallback(
    async (kbUuid: string): Promise<KbDocumentList | null> => {
      try {
        const list = await listKbDocuments(kbUuid);
        setDocsByKb((current) => new Map(current).set(kbUuid, list));
        if (entry && list.items.length > 0) {
          const loaded = await loadIndexInfo(
            entry.uuid,
            list.items.map((item) => item.uuid),
          );
          setIndexInfo((current) => new Map([...current, ...loaded]));
        }
        return list;
      } catch (error) {
        report("load documents", error);
        return null;
      }
    },
    [entry, report],
  );

  const toggleKb = (kbUuid: string) => {
    setExpandedKbs((current) => toggled(current, kbUuid));
    if (!docsByKb.has(kbUuid)) void loadDocs(kbUuid);
  };

  const loadMarkdown = useCallback(async (doc: StorageObject): Promise<string> => {
    const cached = markdownCache.current.get(doc.uuid);
    if (cached !== undefined) return cached;
    const markdown = await getDocumentMarkdown(doc.uuid);
    markdownCache.current.set(doc.uuid, markdown);
    setOutlines((current) => new Map(current).set(doc.uuid, extractOutline(markdown)));
    return markdown;
  }, []);

  /** 保存或他人修改后刷新缓存与大纲。 */
  const rememberMarkdown = useCallback((docUuid: string, markdown: string) => {
    markdownCache.current.set(docUuid, markdown);
    setOutlines((current) => new Map(current).set(docUuid, extractOutline(markdown)));
  }, []);

  const forgetMarkdown = useCallback((docUuid: string) => {
    markdownCache.current.delete(docUuid);
  }, []);

  const toggleDoc = (doc: StorageObject) => {
    if (!isNativeDocument(doc)) return;
    setExpandedDocs((current) => toggled(current, doc.uuid));
    if (!outlines.has(doc.uuid)) {
      loadMarkdown(doc).catch((error: unknown) => report("load outline", error));
    }
  };

  const openDoc = (kb: StorageObject, doc: StorageObject, headingIndex: number | null = null) => {
    setSelection((current) => ({ kb, doc, headingIndex, nonce: (current?.nonce ?? 0) + 1 }));
  };

  /** 搜索过滤需要知道哪些文档属于文本知识库：补齐尚未展开的知识库的文档列表。 */
  const ensureAllDocs = useCallback(async (): Promise<Map<string, StorageObject[]>> => {
    const lists = await Promise.all(
      kbs.map(async (kb) => [kb.uuid, docsByKb.get(kb.uuid) ?? (await loadDocs(kb.uuid))] as const),
    );
    return new Map(lists.map(([kbUuid, list]) => [kbUuid, list?.items ?? []]));
  }, [kbs, docsByKb, loadDocs]);

  /** 对象被改名 / 移动 / 删除后，重新拉取相关知识库的文档列表。 */
  const reloadKb = useCallback((kbUuid: string) => loadDocs(kbUuid), [loadDocs]);

  const refreshAll = () => {
    if (!entry) return;
    markdownCache.current.clear();
    setOutlines(new Map());
    setDocsByKb(new Map());
    void loadKbs(entry).then(() => {
      expandedKbs.forEach((kbUuid) => void loadDocs(kbUuid));
    });
  };

  return {
    entries,
    entry,
    setEntry,
    containerUuid,
    kbs,
    loading,
    expandedKbs,
    expandedDocs,
    docsByKb,
    indexInfo,
    outlines,
    selection,
    setSelection,
    toggleKb,
    toggleDoc,
    openDoc,
    loadMarkdown,
    rememberMarkdown,
    forgetMarkdown,
    reloadKb,
    ensureAllDocs,
    reloadKbs: () => (entry ? loadKbs(entry) : Promise.resolve()),
    refreshAll,
  };
}

export type TextKbTreeModel = ReturnType<typeof useTextKbTree>;
