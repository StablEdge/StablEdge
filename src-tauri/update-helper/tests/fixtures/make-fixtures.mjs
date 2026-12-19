#!/usr/bin/env node
/**
 * Test fixtures for the signature check of the Linux update helper (minisign format, as wrapped by
 * the Tauri updater: public key and signature are each the base64 of the minisign text).
 *
 *   node make-fixtures.mjs payload <file>
 *     Write the payload: PAYLOAD_SIZE bytes, byte i = (i * PAYLOAD_MUL + PAYLOAD_ADD) % PAYLOAD_MOD.
 *
 *   node make-fixtures.mjs script-key <payload> <out dir> <name>
 *     Make a new Ed25519 key in memory, write pubkey-<name>.txt, payload.sig-<name>-prehashed.txt and
 *     payload.sig-<name>-legacy.txt into <out dir>. The private key is never written anywhere.
 *     This exists because the release tool (tauri signer) cannot produce the legacy format.
 *
 *   node make-fixtures.mjs verify <public key file> <signature file> <payload>
 *     Independent check, not using any minisign library. Prints one line:
 *       format=<prehashed|legacy> key_id=<match|mismatch> signature=<ok|bad|skipped> global=<ok|bad|skipped>
 *     Exit code 0 whatever the result is; 2 when a file cannot be parsed.
 *
 * Only node:crypto is used. Nothing is read from or written to anywhere but the paths given.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PAYLOAD_SIZE = 4099;
const PAYLOAD_MUL = 31;
const PAYLOAD_ADD = 7;
const PAYLOAD_MOD = 251;

const ALG_LEGACY = Buffer.from("Ed", "latin1");
const ALG_PREHASHED = Buffer.from("ED", "latin1");
const KEY_ID_BYTES = 8;
const PUBLIC_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const ALG_BYTES = 2;
const PUBLIC_KEY_BLOB_BYTES = ALG_BYTES + KEY_ID_BYTES + PUBLIC_KEY_BYTES;
const SIGNATURE_BLOB_BYTES = ALG_BYTES + KEY_ID_BYTES + SIGNATURE_BYTES;
/** DER header of an Ed25519 SubjectPublicKeyInfo; the 32 key bytes follow it. */
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const UNTRUSTED_PREFIX = "untrusted comment: ";
const TRUSTED_PREFIX = "trusted comment: ";
const HASH = "blake2b512";
const MS_PER_SECOND = 1000;
const EXIT_USAGE = 1;
const EXIT_UNPARSABLE = 2;

/** The Tauri wrapping: base64 of the whole minisign text. */
const wrap = (text) => Buffer.from(text, "utf-8").toString("base64");
const unwrap = (file) => Buffer.from(fs.readFileSync(file, "utf-8").trim(), "base64").toString("utf-8");
const prehash = (payload) => crypto.createHash(HASH).update(payload).digest();

function payloadBytes() {
  const bytes = Buffer.alloc(PAYLOAD_SIZE);
  for (let i = 0; i < PAYLOAD_SIZE; i += 1) bytes[i] = (i * PAYLOAD_MUL + PAYLOAD_ADD) % PAYLOAD_MOD;
  return bytes;
}

function publicKeyText(keyId, rawPublicKey) {
  const blob = Buffer.concat([ALG_LEGACY, keyId, rawPublicKey]);
  const id = Buffer.from(keyId).reverse().toString("hex").toUpperCase();
  return `${UNTRUSTED_PREFIX}minisign public key: ${id}\n${blob.toString("base64")}\n`;
}

/** One minisign signature text. prehashed false gives the legacy format (the payload itself is signed). */
function signatureText({ privateKey, keyId, payload, payloadName, prehashed, seconds }) {
  const signed = prehashed ? prehash(payload) : payload;
  const signature = crypto.sign(null, signed, privateKey);
  const trusted = `timestamp:${seconds}\tfile:${payloadName}`;
  const global = crypto.sign(null, Buffer.concat([signature, Buffer.from(trusted, "utf-8")]), privateKey);
  const blob = Buffer.concat([prehashed ? ALG_PREHASHED : ALG_LEGACY, keyId, signature]);
  return (
    `${UNTRUSTED_PREFIX}signature from a throwaway test key (make-fixtures.mjs)\n` +
    `${blob.toString("base64")}\n${TRUSTED_PREFIX}${trusted}\n${global.toString("base64")}\n`
  );
}

function scriptKey(payloadFile, outDir, name) {
  const payload = fs.readFileSync(payloadFile);
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const rawPublicKey = publicKey.export({ format: "der", type: "spki" }).subarray(-PUBLIC_KEY_BYTES);
  const keyId = crypto.randomBytes(KEY_ID_BYTES);
  const common = {
    privateKey,
    keyId,
    payload,
    payloadName: path.basename(payloadFile),
    seconds: Math.floor(Date.now() / MS_PER_SECOND),
  };
  const files = {
    [`pubkey-${name}.txt`]: wrap(publicKeyText(keyId, rawPublicKey)),
    [`payload.sig-${name}-prehashed.txt`]: wrap(signatureText({ ...common, prehashed: true })),
    [`payload.sig-${name}-legacy.txt`]: wrap(signatureText({ ...common, prehashed: false })),
  };
  for (const [file, content] of Object.entries(files)) {
    // wx: never overwrite; a second run into the same directory must fail.
    fs.writeFileSync(path.join(outDir, file), content, { flag: "wx", mode: 0o644 });
  }
}

function parsePublicKey(file) {
  const lines = unwrap(file).split("\n");
  const blob = Buffer.from(lines[1] ?? "", "base64");
  if (!lines[0]?.startsWith(UNTRUSTED_PREFIX) || blob.length !== PUBLIC_KEY_BLOB_BYTES) return null;
  return { keyId: blob.subarray(ALG_BYTES, ALG_BYTES + KEY_ID_BYTES), raw: blob.subarray(-PUBLIC_KEY_BYTES) };
}

function parseSignature(file) {
  const lines = unwrap(file).split("\n");
  const blob = Buffer.from(lines[1] ?? "", "base64");
  const global = Buffer.from(lines[3] ?? "", "base64");
  const shaped =
    lines[0]?.startsWith(UNTRUSTED_PREFIX) &&
    lines[2]?.startsWith(TRUSTED_PREFIX) &&
    blob.length === SIGNATURE_BLOB_BYTES &&
    global.length === SIGNATURE_BYTES;
  if (!shaped) return null;
  const alg = blob.subarray(0, ALG_BYTES);
  if (!alg.equals(ALG_LEGACY) && !alg.equals(ALG_PREHASHED)) return null;
  return {
    prehashed: alg.equals(ALG_PREHASHED),
    keyId: blob.subarray(ALG_BYTES, ALG_BYTES + KEY_ID_BYTES),
    signature: blob.subarray(-SIGNATURE_BYTES),
    trusted: lines[2].slice(TRUSTED_PREFIX.length),
    global,
  };
}

function verify(publicKeyFile, signatureFile, payloadFile) {
  const key = parsePublicKey(publicKeyFile);
  const sig = parseSignature(signatureFile);
  if (key === null || sig === null) {
    console.log(`unparsable: ${key === null ? "public key" : "signature"}`);
    return EXIT_UNPARSABLE;
  }
  const format = sig.prehashed ? "prehashed" : "legacy";
  if (!key.keyId.equals(sig.keyId)) {
    console.log(`format=${format} key_id=mismatch signature=skipped global=skipped`);
    return 0;
  }
  const keyObject = crypto.createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, key.raw]),
    format: "der",
    type: "spki",
  });
  const payload = fs.readFileSync(payloadFile);
  const signed = sig.prehashed ? prehash(payload) : payload;
  const signatureOk = crypto.verify(null, signed, keyObject, sig.signature);
  const globalData = Buffer.concat([sig.signature, Buffer.from(sig.trusted, "utf-8")]);
  const globalOk = crypto.verify(null, globalData, keyObject, sig.global);
  const word = (ok) => (ok ? "ok" : "bad");
  console.log(`format=${format} key_id=match signature=${word(signatureOk)} global=${word(globalOk)}`);
  return 0;
}

const [command, ...rest] = process.argv.slice(2);
if (command === "payload" && rest.length === 1) {
  fs.writeFileSync(rest[0], payloadBytes(), { flag: "wx", mode: 0o644 });
} else if (command === "script-key" && rest.length === 3) {
  scriptKey(rest[0], rest[1], rest[2]);
} else if (command === "verify" && rest.length === 3) {
  process.exitCode = verify(rest[0], rest[1], rest[2]);
} else {
  console.error("usage: make-fixtures.mjs payload <file> | script-key <payload> <out dir> <name> | verify <public key> <signature> <payload>");
  process.exitCode = EXIT_USAGE;
}
