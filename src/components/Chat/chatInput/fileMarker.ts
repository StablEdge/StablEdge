export const FILE_MARKER_DIRECTORY_KIND = "directory";

export interface ParsedFileMarker {
  id: string;
  name: string;
  path: string;
  isDirectory: boolean;
}

const FILE_MARKER_RE = /^<file:([^|]+)\|([^|]+)\|([^>|]*)(?:\|([^>]+))?>$/;

export function parseFileMarker(marker: string): ParsedFileMarker | null {
  const match = marker.match(FILE_MARKER_RE);
  if (!match) return null;
  const [, id, name, path, kind] = match;
  return {
    id,
    name,
    path,
    isDirectory: kind === FILE_MARKER_DIRECTORY_KIND,
  };
}

export function serializeFileMarker(file: {
  id: string;
  name: string;
  path: string;
  isDirectory?: boolean;
}): string {
  const directorySuffix = file.isDirectory ? `|${FILE_MARKER_DIRECTORY_KIND}` : "";
  return `<file:${file.id}|${file.name}|${file.path}${directorySuffix}>`;
}
