export const PLUGIN_ICON_PIXEL_SIZE = 200;
export const PLUGIN_ICON_MAX_BYTES = 500 * 1024;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width/height from the IHDR chunk, or null when the bytes are not a PNG. */
export function pngSize(bytes) {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_MAGIC)) return null;
  if (bytes.subarray(12, 16).toString("latin1") !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * Pack gate mirrored from Host `require_pack_icon`: a new package must declare a
 * PNG icon resource listed in `files`, exactly PLUGIN_ICON_PIXEL_SIZE square.
 * Returns an error message, or null when the icon is acceptable.
 */
export async function packIconError(manifest, readPayloadFile) {
  const size = PLUGIN_ICON_PIXEL_SIZE;
  const resourceId = manifest.icon?.resource_id;
  if (!resourceId) {
    return `icon is required: declare a ${size}x${size} PNG resource and reference it from icon.resource_id`;
  }
  const resource = manifest.contributions?.resources?.find((item) => item.id === resourceId);
  if (!resource) return `icon resource_id not found: ${resourceId}`;
  if (resource.media_type !== "image/png") return "icon media_type must be image/png";
  const path = String(resource.path).replaceAll("\\", "/");
  if (!(path in (manifest.files ?? {}))) return `icon path not in files: ${path}`;
  const bytes = await readPayloadFile(path);
  if (bytes.length > PLUGIN_ICON_MAX_BYTES) return `icon exceeds ${PLUGIN_ICON_MAX_BYTES} bytes`;
  const dimensions = pngSize(bytes);
  if (!dimensions) return "icon is not a PNG file";
  if (dimensions.width !== size || dimensions.height !== size) {
    return `icon must be ${size}x${size}, got ${dimensions.width}x${dimensions.height}`;
  }
  return null;
}
