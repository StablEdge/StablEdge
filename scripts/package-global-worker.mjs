import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import prettier from "prettier";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const input = resolve(process.argv[2] ?? "");
if (!process.argv[2]) {
  throw new Error("usage: npm run plugin:pack-worker -- <worker-directory> [output.seworker]");
}

async function packageFiles(directory) {
  const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error(`symbolic link is forbidden: ${entry.name}`);
    if (entry.name === "__pycache__" || entry.name === ".DS_Store") continue;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await packageFiles(path)));
    else if (entry.isFile() && relative(input, path).replaceAll("\\", "/") !== "worker.json")
      files.push(path);
  }
  return files;
}

function jcs(value) {
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${jcs(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const manifestPath = resolve(input, "worker.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const files = await packageFiles(input);
manifest.files = Object.fromEntries(
  await Promise.all(
    files.map(async (path) => [
      relative(input, path).replaceAll("\\", "/"),
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    ]),
  ),
);
manifest.signature = "";

const keyPath = resolve(projectRoot, "plugin/official/signing-key.local.json");
const { privateKeyPem } = JSON.parse(await readFile(keyPath, "utf8"));
const privateKey = createPrivateKey(privateKeyPem);
const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).subarray(-32);
manifest.publisher_key_id = createHash("sha256").update(publicKey).digest("hex");
manifest.singleton ??= false;
const payload = Buffer.concat([
  Buffer.from("STABLEDGE_GLOBAL_WORKER_MANIFEST_V1\0"),
  Buffer.from(jcs(manifest), "utf8"),
]);
manifest.signature = sign(null, payload, privateKey).toString("base64");
const manifestJson = await prettier.format(JSON.stringify(manifest), { parser: "json" });
await writeFile(manifestPath, manifestJson, "utf8");

const output = resolve(
  process.argv[3] ?? `dist/workers/${manifest.service_id}-${manifest.version}.seworker`,
);
const zip = new JSZip();
const zipDate = new Date("1980-01-01T00:00:00.000Z");
zip.file("worker.json", manifestJson, {
  date: zipDate,
  createFolders: false,
});
for (const path of files) {
  zip.file(relative(input, path).replaceAll("\\", "/"), await readFile(path), {
    date: zipDate,
    createFolders: false,
  });
}
await mkdir(dirname(output), { recursive: true });
await writeFile(
  output,
  await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
    platform: "UNIX",
  }),
);
console.log(`Packaged signed global Worker: ${output}`);
