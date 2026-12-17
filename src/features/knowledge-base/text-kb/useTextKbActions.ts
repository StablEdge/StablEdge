/**
 * 文本知识库的管理操作（方案 3.5）：新建知识库 / 文档、改名（文档与自建目录）、移动、
 * 同级排序、删除、导出整库。每个操作成功后刷新受影响的列表，并同步当前打开的文档。
 */
import { useState } from "react";
import {
  createStorageFolder,
  deleteStorageFile,
  type StorageObject,
} from "../../../api/storageApi";
import {
  createStorageDocument,
  moveDocument,
  renameDocument,
  reorderDocument,
} from "../../../api/storageDocumentsApi";
import { isStorageConflict } from "../../../api/storageErrors";
import { CMD } from "../../../platform/commands";
import { pickSaveFilePath } from "../../../platform/dialog";
import { invokeCmd } from "../../../platform/invoke";
import { TEXT_KB_EXPORT_EXTENSION, TEXT_KB_EXPORT_FILTER_NAME } from "./constants";
import { writeKbAnnotations } from "./kbAnnotationStorage";
import { buildKnowledgeBaseMarkdown, ensureTextKbContainer, isNativeDocument } from "./textKbData";
import type { SiblingReorder } from "./useSiblingDrag";
import type { TextKbTreeModel } from "./useTextKbTree";

/** 需要特定提示的操作：改名的 403、排序的 409 含义明确（§5.2）。 */
export type TextKbErrorContext = "rename" | "reorder";

export type TextKbDialog =
  | { kind: "createKb" }
  | { kind: "createDoc"; kb: StorageObject }
  | { kind: "renameDoc"; kb: StorageObject; doc: StorageObject }
  | { kind: "renameKb"; kb: StorageObject }
  | { kind: "moveDoc"; kb: StorageObject; doc: StorageObject }
  | { kind: "deleteDoc"; kb: StorageObject; doc: StorageObject };

export function useTextKbActions(
  tree: TextKbTreeModel,
  onError: (error: unknown, context?: TextKbErrorContext) => void,
) {
  const [dialog, setDialog] = useState<TextKbDialog | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (task: () => Promise<void>, context?: TextKbErrorContext) => {
    setBusy(true);
    try {
      await task();
      setDialog(null);
    } catch (error) {
      onError(error, context);
    } finally {
      setBusy(false);
    }
  };

  const findDoc = async (kbUuid: string, docUuid: string) => {
    const list = await tree.reloadKb(kbUuid);
    return list?.items.find((item) => item.uuid === docUuid) ?? null;
  };

  const createKb = (name: string) =>
    run(async () => {
      const entry = tree.entry;
      if (!entry) return;
      const container = tree.containerUuid ?? (await ensureTextKbContainer(entry.uuid));
      await createStorageFolder(container, name);
      await tree.reloadKbs();
    });

  const createDoc = (kb: StorageObject, name: string) =>
    run(async () => {
      const created = await createStorageDocument(kb.uuid, name, "");
      const doc = await findDoc(kb.uuid, created.uuid);
      if (!tree.expandedKbs.has(kb.uuid)) tree.toggleKb(kb.uuid);
      if (doc) tree.openDoc(kb, doc);
    });

  const renameDoc = (kb: StorageObject, doc: StorageObject, name: string) =>
    run(async () => {
      await renameDocument(doc.uuid, name, doc.updated_at);
      const renamed = await findDoc(kb.uuid, doc.uuid);
      tree.setSelection((current) =>
        current?.doc.uuid === doc.uuid && renamed ? { ...current, doc: renamed } : current,
      );
    }, "rename");

  /** 自建目录（知识库）改名：UUID 与子树不变，只刷新知识库列表与当前选中项。 */
  const renameKb = (kb: StorageObject, name: string) =>
    run(async () => {
      const written = await renameDocument(kb.uuid, name, kb.updated_at);
      await tree.reloadKbs();
      tree.setSelection((current) =>
        current?.kb.uuid === kb.uuid
          ? {
              ...current,
              kb: { ...current.kb, name: written.name, updated_at: written.updated_at },
            }
          : current,
      );
    }, "rename");

  const reloadParent = (parentUuid: string) =>
    parentUuid === tree.containerUuid ? tree.reloadKbs() : tree.reloadKb(parentUuid);

  /** 同级排序：响应不含 sort_order，成功后重拉顺序；409（位置已变化）也刷新再提示。 */
  const reorder = async ({ parentUuid, objectUuid, anchor }: SiblingReorder) => {
    try {
      await reorderDocument(objectUuid, anchor);
      await reloadParent(parentUuid);
    } catch (error) {
      if (isStorageConflict(error)) await reloadParent(parentUuid);
      onError(error, "reorder");
    }
  };

  const moveDoc = (kb: StorageObject, doc: StorageObject, target: StorageObject) =>
    run(async () => {
      await moveDocument(doc.uuid, target.uuid);
      await tree.reloadKb(kb.uuid);
      const moved = await findDoc(target.uuid, doc.uuid);
      tree.setSelection((current) =>
        current?.doc.uuid === doc.uuid && moved ? { ...current, kb: target, doc: moved } : current,
      );
    });

  const deleteDoc = (kb: StorageObject, doc: StorageObject) =>
    run(async () => {
      await deleteStorageFile(doc.uuid);
      tree.forgetMarkdown(doc.uuid);
      writeKbAnnotations(doc.uuid, []);
      await tree.reloadKb(kb.uuid);
      tree.setSelection((current) => (current?.doc.uuid === doc.uuid ? null : current));
    });

  /** 导出整库：只拼原生文档，上传的文件不是 Markdown，不拼入（方案 2.2）。 */
  const exportKb = (kb: StorageObject) =>
    run(async () => {
      const list = tree.docsByKb.get(kb.uuid) ?? (await tree.reloadKb(kb.uuid));
      const docs = (list?.items ?? []).filter(isNativeDocument);
      const parts: { name: string; markdown: string }[] = [];
      for (const doc of docs)
        parts.push({ name: doc.name, markdown: await tree.loadMarkdown(doc) });
      const path = await pickSaveFilePath({
        defaultPath: `${kb.name}.${TEXT_KB_EXPORT_EXTENSION}`,
        filters: [{ name: TEXT_KB_EXPORT_FILTER_NAME, extensions: [TEXT_KB_EXPORT_EXTENSION] }],
      });
      if (!path) return;
      await invokeCmd(CMD.FS_WRITE_TEXT, {
        path,
        content: buildKnowledgeBaseMarkdown(kb.name, parts),
      });
    });

  return {
    dialog,
    setDialog,
    busy,
    createKb,
    createDoc,
    renameDoc,
    renameKb,
    reorder,
    moveDoc,
    deleteDoc,
    exportKb,
  };
}

export type TextKbActionsModel = ReturnType<typeof useTextKbActions>;
