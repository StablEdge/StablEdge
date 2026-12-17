import type { ReleaseImageData } from "../generated/commands";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";

/** 远程发布图片只能经宿主安全下载，前端不得直接使用 DAB 下发的 URL。 */
export function loadReleaseImage(url: string): Promise<ReleaseImageData> {
  return invokeCmd(CMD.UPDATE_RELEASE_IMAGE_DATA_URL, { url });
}
