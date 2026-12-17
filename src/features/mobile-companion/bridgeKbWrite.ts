/**
 * 知识库写请求（docs/手机随行配对方案.md §6.18）：上传、建目录、改名、删除、编辑与新建文档、
 * 新建文本知识库。都走桌面知识库页面已有的云端接口；成功后不推送，手机自己刷新。
 *
 * 云端口径（Storage API §5.12 / §5.14）：只有原生文档能改名；只能删文件和文档，目录不能删，
 * 且只有创建人本人能删。
 */
import type { MobileAck } from "../../api/mobile";
import {
  createStorageFolder,
  deleteStorageFile,
  uploadStorageFile,
  type StorageObject,
} from "../../api/storageApi";
import { getStorageObjectDetail } from "../../api/storageDocumentContent";
import {
  createStorageDocument,
  renameDocument,
  updateDocumentContent,
} from "../../api/storageDocumentsApi";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { ensureTextKbContainer } from "../knowledge-base/text-kb/textKbData";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { invalidateKbIndex, listItem } from "./bridgeKb";
import { KB_CONFLICT, kbFailure, kbSignedIn, KB_SIGNED_OUT } from "./bridgeKbErrors";

export const KB_WRITE_TYPES: ReadonlySet<string> = new Set([
  "kb.upload",
  "kb.folder.create",
  "kb.rename",
  "kb.delete",
  "kb.doc.save",
  "kb.doc.create",
  "kb.textkb.create",
]);

/** 宿主把 `file_id` 换成的收件箱文件（同 message.send 的附件）。 */
type ReceivedFile = { name: string; mime: string; size: number; path: string };

const isReceived = (value: unknown): value is ReceivedFile =>
  Boolean(value) &&
  typeof value === "object" &&
  typeof (value as ReceivedFile).path === "string" &&
  typeof (value as ReceivedFile).name === "string";

const name = (body: Body) => str(body.name).trim();

/** 写接口的返回不带 capabilities，再取一次元数据给手机准确的 can_write / can_delete。 */
async function objectOf(written: Omit<StorageObject, "capabilities" | "visibility">) {
  const detail = await getStorageObjectDetail(written.uuid).catch(() => null);
  return listItem(detail ?? written);
}

function dataUrlBytes(url: string): Uint8Array {
  const binary = atob(url.slice(url.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function upload(body: Body): Promise<MobileAck> {
  const parent = str(body.parent_uuid);
  if (!parent || !isReceived(body.file)) return fail(ACK.BAD_REQUEST);
  const received = body.file;
  const url = await invokeCmd(CMD.FS_READ_AS_DATA_URL, { path: received.path });
  const file = new File([dataUrlBytes(url)], received.name, {
    type: received.mime || "application/octet-stream",
  });
  const result = await uploadStorageFile(file, parent);
  if (!result.object) return fail(ACK.INTERNAL, "upload did not complete");
  return { ok: true, body: { object: listItem(result.object) } };
}

async function folderCreate(body: Body): Promise<MobileAck> {
  const parent = str(body.parent_uuid);
  if (!parent || !name(body)) return fail(ACK.BAD_REQUEST);
  const folder = await createStorageFolder(parent, name(body));
  return { ok: true, body: { object: await objectOf(folder) } };
}

async function rename(body: Body): Promise<MobileAck> {
  const objectUuid = str(body.object_uuid);
  if (!objectUuid || !name(body)) return fail(ACK.BAD_REQUEST);
  const detail = await getStorageObjectDetail(objectUuid);
  if (detail.object_kind !== "doc") {
    return fail(ACK.BAD_REQUEST, "rename not supported for files and folders");
  }
  const renamed = await renameDocument(objectUuid, name(body));
  return { ok: true, body: { object: await objectOf(renamed) } };
}

async function remove(body: Body): Promise<MobileAck> {
  const objectUuid = str(body.object_uuid);
  if (!objectUuid) return fail(ACK.BAD_REQUEST);
  const detail = await getStorageObjectDetail(objectUuid);
  if (detail.is_dir) return fail(ACK.BAD_REQUEST, "delete not supported for folders");
  await deleteStorageFile(objectUuid);
  return { ok: true, body: {} };
}

async function docSave(body: Body): Promise<MobileAck> {
  const objectUuid = str(body.object_uuid);
  const base = body.base_updated_at;
  if (!objectUuid || typeof body.markdown !== "string") return fail(ACK.BAD_REQUEST);
  if (base !== undefined && base !== null && typeof base !== "string") {
    return fail(ACK.BAD_REQUEST);
  }
  const detail = await getStorageObjectDetail(objectUuid);
  if (detail.object_kind !== "doc") return fail(ACK.BAD_REQUEST, "not a text document");
  if (typeof base === "string" && (detail.updated_at ?? "") !== base) {
    return fail(KB_CONFLICT, "document was changed elsewhere");
  }
  const saved = await updateDocumentContent(objectUuid, body.markdown);
  return { ok: true, body: { updated_at: saved.updated_at ?? null } };
}

async function docCreate(body: Body): Promise<MobileAck> {
  const parent = str(body.parent_uuid);
  const markdown = body.markdown;
  if (!parent || !name(body)) return fail(ACK.BAD_REQUEST);
  if (markdown !== undefined && typeof markdown !== "string") return fail(ACK.BAD_REQUEST);
  const created = await createStorageDocument(parent, name(body), markdown);
  return { ok: true, body: { object: await objectOf(created) } };
}

async function textKbCreate(body: Body): Promise<MobileAck> {
  const entry = str(body.entry_uuid);
  if (!entry || !name(body)) return fail(ACK.BAD_REQUEST);
  const container = await ensureTextKbContainer(entry);
  const kb = await createStorageFolder(container, name(body));
  return { ok: true, body: { kb: { uuid: kb.uuid, name: kb.name } } };
}

const HANDLERS: Record<string, (body: Body) => Promise<MobileAck>> = {
  "kb.upload": upload,
  "kb.folder.create": folderCreate,
  "kb.rename": rename,
  "kb.delete": remove,
  "kb.doc.save": docSave,
  "kb.doc.create": docCreate,
  "kb.textkb.create": textKbCreate,
};

export async function handleKbWrite(type: string, body: Body): Promise<MobileAck> {
  const handler = HANDLERS[type];
  if (!handler) return fail(ACK.BAD_REQUEST, "unsupported");
  if (!kbSignedIn()) return KB_SIGNED_OUT();
  try {
    return await handler(body);
  } catch (error) {
    return kbFailure(error);
  } finally {
    invalidateKbIndex();
  }
}
