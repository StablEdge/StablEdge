/**
 * 文本知识库搜索（方案 3.4）：同时查文档（`op=search`）和段落（`op=search_blocks`），
 * 在入口范围内检索后，前端只保留属于文本知识库（或选定的某个知识库）的命中。
 * B5（按知识库过滤）到位前，过滤后一页可能不足 `TEXT_KB_SEARCH_PAGE_SIZE` 条，用「加载更多」补。
 */
import { useCallback, useRef, useState } from "react";
import type { StorageObject } from "../../../api/storageApi";
import { searchDocumentBlocks, searchDocuments } from "../../../api/storageDocumentsApi";
import { TEXT_KB_BLOCK_NODE_TYPES, TEXT_KB_SEARCH_PAGE_SIZE } from "./constants";
import type { TextKbTreeModel } from "./useTextKbTree";

export interface TextKbDocHit {
  kb: StorageObject;
  doc: StorageObject;
  highlight: string;
}

export interface TextKbBlockHit extends TextKbDocHit {
  nodeUuid: string;
  headingPath: string[];
}

interface SearchState {
  query: string;
  docHits: TextKbDocHit[];
  blockHits: TextKbBlockHit[];
  page: number;
  hasMore: boolean;
}

const EMPTY: SearchState = { query: "", docHits: [], blockHits: [], page: 0, hasMore: false };

type DocIndex = Map<string, { kb: StorageObject; doc: StorageObject }>;

function buildIndex(
  kbs: readonly StorageObject[],
  docs: Map<string, StorageObject[]>,
  scopeKbUuid: string | null,
): DocIndex {
  const index: DocIndex = new Map();
  for (const kb of kbs) {
    if (scopeKbUuid && kb.uuid !== scopeKbUuid) continue;
    for (const doc of docs.get(kb.uuid) ?? []) index.set(doc.uuid, { kb, doc });
  }
  return index;
}

export function useTextKbSearch(tree: TextKbTreeModel, onError: (error: unknown) => void) {
  const [state, setState] = useState<SearchState>(EMPTY);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const indexRef = useRef<DocIndex>(new Map());

  const fetchPage = useCallback(
    async (query: string, page: number, index: DocIndex, run: number) => {
      const folderUuid = tree.entry?.uuid;
      if (!folderUuid) return;
      const paging = { folderUuid, page, pageSize: TEXT_KB_SEARCH_PAGE_SIZE };
      const [docs, blocks] = await Promise.all([
        searchDocuments(query, paging),
        searchDocumentBlocks(query, { ...paging, nodeTypes: [...TEXT_KB_BLOCK_NODE_TYPES] }),
      ]);
      if (run !== seq.current) return;
      const docHits = docs.items.flatMap((item) => {
        const owner = index.get(item.object_uuid);
        return owner ? [{ ...owner, highlight: item.highlight }] : [];
      });
      const blockHits = blocks.items.flatMap((item) => {
        const owner = index.get(item.object_uuid);
        return owner
          ? [
              {
                ...owner,
                highlight: item.highlight,
                nodeUuid: item.node_uuid,
                headingPath: item.heading_path,
              },
            ]
          : [];
      });
      const reachedEnd = page * TEXT_KB_SEARCH_PAGE_SIZE;
      setState((current) => ({
        query,
        page,
        docHits: page === 1 ? docHits : [...current.docHits, ...docHits],
        blockHits: page === 1 ? blockHits : [...current.blockHits, ...blockHits],
        hasMore: reachedEnd < docs.total || reachedEnd < blocks.total,
      }));
    },
    [tree.entry?.uuid],
  );

  const guarded = useCallback(
    async (task: (run: number) => Promise<void>) => {
      const run = ++seq.current;
      setLoading(true);
      try {
        await task(run);
      } catch (error) {
        if (run === seq.current) onError(error);
      } finally {
        if (run === seq.current) setLoading(false);
      }
    },
    [onError],
  );

  const clear = () => {
    seq.current += 1;
    setLoading(false);
    setState(EMPTY);
  };

  const search = (query: string, scopeKbUuid: string | null) => {
    const trimmed = query.trim();
    if (!trimmed) {
      clear();
      return;
    }
    void guarded(async (run) => {
      const docs = await tree.ensureAllDocs();
      indexRef.current = buildIndex(tree.kbs, docs, scopeKbUuid);
      await fetchPage(trimmed, 1, indexRef.current, run);
    });
  };

  const loadMore = () => {
    if (!state.hasMore || loading) return;
    void guarded((run) => fetchPage(state.query, state.page + 1, indexRef.current, run));
  };

  return { ...state, active: state.query !== "", loading, search, loadMore, clear };
}

export type TextKbSearchModel = ReturnType<typeof useTextKbSearch>;
