import {
  DEFAULT_FIREBASE_CONFIG,
  EncryptedConfigEnvelope,
  FirebaseWebConfig,
} from "../types";
import { isFirebaseConfigComplete } from "./configParser";
import { base64ToUint8Array, uint8ArrayToBase64 } from "./crypto";

const PBKDF2_ITERATIONS = 310_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export function isEncryptedConfigEnvelope(
  value: unknown
): value is EncryptedConfigEnvelope {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.v === 1 &&
    candidate.kdf === "PBKDF2-SHA256" &&
    typeof candidate.iterations === "number" &&
    candidate.iterations > 0 &&
    typeof candidate.salt === "string" &&
    typeof candidate.iv === "string" &&
    typeof candidate.ciphertext === "string"
  );
}

export async function encryptFirebaseConfig(
  config: FirebaseWebConfig,
  password: string
): Promise<EncryptedConfigEnvelope> {
  if (!isFirebaseConfigComplete(config)) {
    throw new Error("Complete all required Firebase config fields before encrypting.");
  }
  if (!password || password.length < 6) {
    throw new Error("Encryption password must be at least 6 characters.");
  }

  const salt = new Uint8Array(SALT_BYTES);
  const iv = new Uint8Array(IV_BYTES);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const aesKey = await deriveAesGcmKey(password, salt, PBKDF2_ITERATIONS, ["encrypt"]);
  const plaintext = new TextEncoder().encode(JSON.stringify(config));

  const encryptedBuffer = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    aesKey,
    toArrayBuffer(plaintext)
  );

  return {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iterations: PBKDF2_ITERATIONS,
    salt: uint8ArrayToBase64(salt),
    iv: uint8ArrayToBase64(iv),
    ciphertext: uint8ArrayToBase64(new Uint8Array(encryptedBuffer)),
  };
}

export async function decryptFirebaseConfig(
  envelope: EncryptedConfigEnvelope,
  password: string
): Promise<FirebaseWebConfig> {
  if (!isEncryptedConfigEnvelope(envelope)) {
    throw new Error("Stored encrypted config is invalid.");
  }
  if (!password) {
    throw new Error("Enter your encryption password.");
  }

  const salt = base64ToUint8Array(envelope.salt);
  const iv = base64ToUint8Array(envelope.iv);
  const ciphertext = base64ToUint8Array(envelope.ciphertext);

  const aesKey = await deriveAesGcmKey(password, salt, envelope.iterations, ["decrypt"]);

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(ciphertext)
    );
  } catch {
    throw new Error("Incorrect password or corrupted encrypted config.");
  }

  try {
    const decoded = new TextDecoder().decode(decryptedBuffer);
    const parsed = JSON.parse(decoded) as Partial<FirebaseWebConfig>;
    const config: FirebaseWebConfig = {
      ...DEFAULT_FIREBASE_CONFIG,
      ...parsed,
      databaseId: parsed.databaseId || "(default)",
    };
    if (!isFirebaseConfigComplete(config)) {
      throw new Error("Incomplete config inside encrypted payload.");
    }
    return config;
  } catch {
    throw new Error("Incorrect password or corrupted encrypted config.");
  }
}

async function deriveAesGcmKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
  usages: KeyUsage[]
): Promise<CryptoKey> {
  const passwordBytes = new TextEncoder().encode(password);
  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toArrayBuffer(passwordBytes),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return globalThis.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
}
