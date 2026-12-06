import {
  DEFAULT_FIREBASE_CONFIG,
  EncryptedConfigEnvelope,
  FirebaseWebConfig,
  StoredAuthSession,
} from "../types";
import { isFirebaseConfigComplete } from "./configParser";
import { base64ToUint8Array, uint8ArrayToBase64 } from "./crypto";

const PBKDF2_ITERATIONS = 310_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export interface DecryptedVaultSecrets {
  config: FirebaseWebConfig;
  authSession: StoredAuthSession | null;
  /** Ephemeral in-memory key for re-encrypting auth session updates without storing password. */
  sessionKey: CryptoKey;
  saltBase64: string;
  iterations: number;
}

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
  password: string,
  authSession: StoredAuthSession | null = null
): Promise<EncryptedConfigEnvelope> {
  if (!isFirebaseConfigComplete(config)) {
    throw new Error("Complete all required Firebase config fields before encrypting.");
  }
  if (!password || password.length < 6) {
    throw new Error("Encryption password must be at least 6 characters.");
  }

  const salt = new Uint8Array(SALT_BYTES);
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const aesKey = await deriveAesGcmKey(password, salt, PBKDF2_ITERATIONS, [
    "encrypt",
    "decrypt",
  ]);
  const payload = authSession ? { config, authSession } : { config };
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));

  const encryptedBuffer = await crypto.subtle.encrypt(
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

export async function reencryptWithSessionKey(
  secrets: DecryptedVaultSecrets,
  config: FirebaseWebConfig,
  authSession: StoredAuthSession | null
): Promise<EncryptedConfigEnvelope> {
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const payload = authSession ? { config, authSession } : { config };
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));

  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    secrets.sessionKey,
    toArrayBuffer(plaintext)
  );

  return {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iterations: secrets.iterations,
    salt: secrets.saltBase64,
    iv: uint8ArrayToBase64(iv),
    ciphertext: uint8ArrayToBase64(new Uint8Array(encryptedBuffer)),
  };
}

export async function decryptFirebaseSecrets(
  envelope: EncryptedConfigEnvelope,
  password: string
): Promise<DecryptedVaultSecrets> {
  if (!isEncryptedConfigEnvelope(envelope)) {
    throw new Error("Stored encrypted config is invalid.");
  }
  if (!password) {
    throw new Error("Enter your encryption password.");
  }

  const salt = base64ToUint8Array(envelope.salt);
  const iv = base64ToUint8Array(envelope.iv);
  const ciphertext = base64ToUint8Array(envelope.ciphertext);

  const aesKey = await deriveAesGcmKey(password, salt, envelope.iterations, [
    "encrypt",
    "decrypt",
  ]);

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(ciphertext)
    );
  } catch {
    throw new Error("Incorrect password or corrupted encrypted config.");
  }

  try {
    const decoded = new TextDecoder().decode(decryptedBuffer);
    const parsed = JSON.parse(decoded) as Record<string, unknown>;

    // Support both wrapped `{ config, authSession }` and legacy `{ apiKey, ... }` payloads.
    const rawConfig = (
      parsed.config && typeof parsed.config === "object" ? parsed.config : parsed
    ) as Partial<FirebaseWebConfig>;

    const config: FirebaseWebConfig = {
      ...DEFAULT_FIREBASE_CONFIG,
      ...rawConfig,
      databaseId: rawConfig.databaseId || "(default)",
    };
    if (!isFirebaseConfigComplete(config)) {
      throw new Error("Incomplete config inside encrypted payload.");
    }

    let authSession: StoredAuthSession | null = null;
    if (parsed.authSession && typeof parsed.authSession === "object") {
      const candidate = parsed.authSession as Record<string, unknown>;
      if (
        typeof candidate.uid === "string" &&
        typeof candidate.refreshToken === "string"
      ) {
        authSession = {
          uid: candidate.uid,
          email: typeof candidate.email === "string" ? candidate.email : null,
          emailVerified: candidate.emailVerified === true,
          refreshToken: candidate.refreshToken,
        };
      }
    }

    return {
      config,
      authSession,
      sessionKey: aesKey,
      saltBase64: envelope.salt,
      iterations: envelope.iterations,
    };
  } catch {
    throw new Error("Incorrect password or corrupted encrypted config.");
  }
}

export async function decryptFirebaseConfig(
  envelope: EncryptedConfigEnvelope,
  password: string
): Promise<FirebaseWebConfig> {
  const secrets = await decryptFirebaseSecrets(envelope, password);
  return secrets.config;
}

async function deriveAesGcmKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
  usages: KeyUsage[]
): Promise<CryptoKey> {
  const passwordBytes = new TextEncoder().encode(password);
  const baseKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(passwordBytes),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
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
