/**
 * 文档保存：防抖自动保存 + 手动保存 + 冲突保护（方案 3.3）。
 *
 * 写入前提由后端判定（Storage API §5.2）：`update_content` 携带上次读到或保存返回的
 * `content_updated_at` 作为 `expected_updated_at`，原样回传。版本不一致时后端返回 409 + 5502，
 * 这里再按「先元数据、后正文」的顺序取对方版本进入冲突处理。
 * `content_updated_at` 只在正文变化时推进，改名、改开放范围不会引起冲突。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { StorageObject } from "../../../api/storageApi";
import { getDocumentMarkdown, getStorageObjectDetail } from "../../../api/storageDocumentContent";
import { createStorageDocument, updateDocumentContent } from "../../../api/storageDocumentsApi";
import { classifyStorageError } from "../../../api/storageErrors";
import {
  TEXT_KB_AUTOSAVE_DELAY_MS,
  TEXT_KB_SAVE_AS_FIRST_SUFFIX,
  TEXT_KB_SAVE_AS_MAX_ATTEMPTS,
} from "./constants";

export type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "conflict" | "error";

export interface SaveConflict {
  remoteMarkdown: string;
  /** 对方版本的 `content_updated_at`；覆盖或放弃时以它为新的写入前提。 */
  remoteContentUpdatedAt: string | null;
}

export interface DocumentSaveOptions {
  kb: StorageObject;
  doc: StorageObject;
  initialMarkdown: string;
  /** 读取正文前从 `GET /storage/{uuid}` 取得的 `content_updated_at`。 */
  initialContentUpdatedAt: string | null;
  /** 正文已写入云端。 */
  onSaved: (markdown: string) => void;
  /** 冲突时用户选择放弃自己的修改：用对方版本替换编辑内容。 */
  onReplaced: (markdown: string) => void;
  /** 冲突时另存为新文档成功。 */
  onSavedAs: (created: { uuid: string; name: string }) => void;
  onError: (error: unknown) => void;
  saveAsName: (name: string, n: number) => string;
}

export function useDocumentSave(options: DocumentSaveOptions) {
  const opts = useRef(options);
  opts.current = options;
  const [status, setStatusState] = useState<SaveStatus>("idle");
  // flush 的调用方要在同一个微任务里知道结果（如「完成」遇到冲突不能退出编辑），等不到重渲染。
  const statusRef = useRef<SaveStatus>("idle");
  const setStatus = useCallback((next: SaveStatus | ((current: SaveStatus) => SaveStatus)) => {
    statusRef.current = typeof next === "function" ? next(statusRef.current) : next;
    setStatusState(statusRef.current);
  }, []);
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  /** 写入前提：上次读到或保存返回的 `content_updated_at`，原样回传给后端比对。 */
  const baseVersion = useRef(options.initialContentUpdatedAt);
  const lastSaved = useRef(options.initialMarkdown);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);

  const write = useCallback(async (markdown: string) => {
    const written = await updateDocumentContent(
      opts.current.doc.uuid,
      markdown,
      baseVersion.current,
    );
    // 以响应为准：响应里没有就没有前提，不沿用旧值冒充。
    baseVersion.current = written.content_updated_at ?? null;
    lastSaved.current = markdown;
    opts.current.onSaved(markdown);
  }, []);

  /** 先取元数据再取正文（§5.2），反过来可能拿到旧正文配新版本。 */
  const readRemote = useCallback(async (): Promise<SaveConflict> => {
    const uuid = opts.current.doc.uuid;
    const detail = await getStorageObjectDetail(uuid);
    const remoteMarkdown = await getDocumentMarkdown(uuid);
    return { remoteMarkdown, remoteContentUpdatedAt: detail.content_updated_at ?? null };
  }, []);

  const save = useCallback(
    async (markdown: string): Promise<void> => {
      if (markdown === lastSaved.current) {
        setStatus((s) => (s === "conflict" ? s : "saved"));
        return;
      }
      setStatus("saving");
      try {
        try {
          await write(markdown);
        } catch (error) {
          if (classifyStorageError(error) !== "version_conflict") throw error;
          const remote = await readRemote();
          const { remoteMarkdown } = remote;
          if (remoteMarkdown !== lastSaved.current && remoteMarkdown !== markdown) {
            // 冲突未解决前草稿不能丢：留在 pending 里，供覆盖 / 另存为使用。
            if (pending.current === null) pending.current = markdown;
            setConflict(remote);
            setStatus("conflict");
            return;
          }
          // 版本推进了但对方正文与我上次保存的或这次要存的一致：换上新前提再写一次。
          baseVersion.current = remote.remoteContentUpdatedAt;
          await write(markdown);
        }
        setStatus(pending.current !== null && pending.current !== markdown ? "dirty" : "saved");
      } catch (error) {
        setStatus("error");
        opts.current.onError(error);
      }
    },
    [write, readRemote, setStatus],
  );

  /** 立即保存未存的修改，返回保存后的状态。 */
  const flush = useCallback(async (): Promise<SaveStatus> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (inFlight.current) await inFlight.current;
    const markdown = pending.current;
    if (markdown === null) return statusRef.current;
    pending.current = null;
    inFlight.current = save(markdown).finally(() => {
      inFlight.current = null;
    });
    await inFlight.current;
    return statusRef.current;
  }, [save]);

  /** 编辑后调用：记录最新正文，停止输入一段时间后自动保存。 */
  const schedule = useCallback(
    (markdown: string) => {
      pending.current = markdown;
      // 冲突待处理时只记录草稿，不自动保存，等用户选择。
      if (conflict) return;
      setStatus(markdown === lastSaved.current ? "saved" : "dirty");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), TEXT_KB_AUTOSAVE_DELAY_MS);
    },
    [conflict, flush, setStatus],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const currentDraft = () => pending.current ?? lastSaved.current;

  /** 以对方版本为写入前提覆盖；此间若又有人保存，仍会再次进入冲突。 */
  const overwrite = async (draft: string) => {
    if (conflict) baseVersion.current = conflict.remoteContentUpdatedAt;
    setConflict(null);
    await save(draft);
  };

  const discardMine = () => {
    if (!conflict) return;
    baseVersion.current = conflict.remoteContentUpdatedAt;
    lastSaved.current = conflict.remoteMarkdown;
    pending.current = null;
    opts.current.onReplaced(conflict.remoteMarkdown);
    setConflict(null);
    setStatus("saved");
  };

  const saveAsNew = async (draft: string) => {
    const { kb, doc, saveAsName } = opts.current;
    setStatus("saving");
    for (let i = 0; i < TEXT_KB_SAVE_AS_MAX_ATTEMPTS; i += 1) {
      const name = saveAsName(doc.name, TEXT_KB_SAVE_AS_FIRST_SUFFIX + i);
      try {
        const created = await createStorageDocument(kb.uuid, name, draft);
        discardMine();
        opts.current.onSavedAs({ uuid: created.uuid, name: created.name });
        return;
      } catch (error) {
        if (classifyStorageError(error) === "name_conflict") continue;
        setStatus("conflict");
        opts.current.onError(error);
        return;
      }
    }
    setStatus("conflict");
  };

  return { status, conflict, schedule, flush, currentDraft, overwrite, discardMine, saveAsNew };
}
