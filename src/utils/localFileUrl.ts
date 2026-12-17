import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";

export async function getLocalFileUrl(localPath: string): Promise<string> {
  return invokeCmd(CMD.FS_READ_AS_DATA_URL, { path: localPath });
}

export function isLocalPath(val: string): boolean {
  if (/^https?:\/\//.test(val)) return false;
  return /^[a-zA-Z]:[/\\]/.test(val) || val.startsWith("/");
}
