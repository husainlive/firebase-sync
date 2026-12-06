import { describe, expect, it } from "vitest";
import {
  decryptFirebaseConfig,
  decryptFirebaseSecrets,
  encryptFirebaseConfig,
  isEncryptedConfigEnvelope,
  reencryptWithSessionKey,
} from "../src/utils/configCrypto";
import { FirebaseWebConfig, StoredAuthSession } from "../src/types";

const sampleConfig: FirebaseWebConfig = {
  apiKey: "AIzaSySecretTestKey123",
  authDomain: "vault-test.firebaseapp.com",
  projectId: "vault-test",
  storageBucket: "vault-test.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abcdef123456",
  databaseId: "(default)",
};

describe("configCrypto", () => {
  it("encrypts and decrypts Firebase config using AES-256-GCM", async () => {
    const envelope = await encryptFirebaseConfig(sampleConfig, "my-strong-password");

    expect(isEncryptedConfigEnvelope(envelope)).toBe(true);
    expect(envelope.v).toBe(1);
    expect(envelope.kdf).toBe("PBKDF2-SHA256");
    expect(envelope.ciphertext).not.toContain(sampleConfig.apiKey);
    expect(envelope.ciphertext).not.toContain(sampleConfig.projectId);

    const decrypted = await decryptFirebaseConfig(envelope, "my-strong-password");
    expect(decrypted).toEqual(sampleConfig);
  });

  it("rejects wrong decryption passwords", async () => {
    const envelope = await encryptFirebaseConfig(sampleConfig, "correct-password");
    await expect(
      decryptFirebaseConfig(envelope, "wrong-password")
    ).rejects.toThrow("Incorrect password or corrupted encrypted config.");
  });

  it("enforces minimum password length", async () => {
    await expect(encryptFirebaseConfig(sampleConfig, "12345")).rejects.toThrow(
      "Encryption password must be at least 6 characters."
    );
  });

  it("encrypts, restores, and re-encrypts auth session using sessionKey", async () => {
    const authSession: StoredAuthSession = {
      uid: "user-123",
      email: "user@example.com",
      emailVerified: true,
      refreshToken: "refresh-token-secret",
    };

    const envelope = await encryptFirebaseConfig(
      sampleConfig,
      "my-strong-password",
      authSession
    );
    expect(envelope.ciphertext).not.toContain("refresh-token-secret");

    const secrets = await decryptFirebaseSecrets(envelope, "my-strong-password");
    expect(secrets.config).toEqual(sampleConfig);
    expect(secrets.authSession).toEqual(authSession);

    const updatedSession: StoredAuthSession = {
      ...authSession,
      refreshToken: "rotated-refresh-token",
    };
    const rotatedEnvelope = await reencryptWithSessionKey(
      secrets,
      sampleConfig,
      updatedSession
    );
    const decryptedAfterRotate = await decryptFirebaseSecrets(
      rotatedEnvelope,
      "my-strong-password"
    );
    expect(decryptedAfterRotate.authSession?.refreshToken).toBe(
      "rotated-refresh-token"
    );
  });
});
