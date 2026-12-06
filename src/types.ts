export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  databaseId: string;
}

export interface StoredAuthSession {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  refreshToken: string;
}

export interface EncryptedConfigEnvelope {
  v: 1;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export type FileEncoding = "utf8" | "base64";

export interface RemoteVaultFile {
  fileId: string;
  path: string;
  content: string;
  encoding: FileEncoding;
  contentHash: string;
  size: number;
  mtime: number;
  deleted: boolean;
  updatedBy: string;
  version: number;
}

export interface LocalSyncRecord {
  path: string;
  fileId: string;
  lastSyncedHash: string;
  lastSyncedVersion: number;
  lastSyncedMtime: number;
  deleted: boolean;
}

export interface FirebaseSyncSettings {
  /** Legacy/unencrypted fallback; cleared whenever `encryptedFirebaseConfig` is saved. */
  firebaseConfig: FirebaseWebConfig | null;
  encryptedFirebaseConfig: EncryptedConfigEnvelope | null;
  deviceId: string;
  deviceName: string;
  autoSyncOnStartup: boolean;
  autoSyncIntervalMinutes: number;
  syncOnFileChange: boolean;
  debounceSeconds: number;
  syncBinaryFiles: boolean;
  maxFileBytes: number;
  excludePatterns: string[];
  requireEmailVerifiedInRulesSnippet: boolean;
  lastSyncTimestamp: number | null;
  syncManifest: Record<string, LocalSyncRecord>;
}

export interface SyncSkippedItem {
  path: string;
  reason: string;
}

export interface SyncErrorItem {
  path?: string;
  message: string;
}

export interface SyncSummary {
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  deletedRemote: number;
  conflicts: string[];
  skipped: SyncSkippedItem[];
  errors: SyncErrorItem[];
  durationMs: number;
}

export type SyncStatusState =
  | "unconfigured"
  | "locked"
  | "signed-out"
  | "idle"
  | "syncing"
  | "synced"
  | "error";

export const DEFAULT_MAX_FILE_BYTES = 700_000;
export const FIRESTORE_SAFE_CONTENT_LIMIT = 950_000;

export const DEFAULT_EXCLUDE_PATTERNS = [
  ".trash/**",
  "**/.DS_Store",
  "**/Thumbs.db",
];

export const DEFAULT_FIREBASE_CONFIG: FirebaseWebConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
  databaseId: "(default)",
};

export const DEFAULT_SETTINGS: FirebaseSyncSettings = {
  firebaseConfig: null,
  encryptedFirebaseConfig: null,
  deviceId: "",
  deviceName: "My Device",
  autoSyncOnStartup: true,
  autoSyncIntervalMinutes: 5,
  syncOnFileChange: true,
  debounceSeconds: 8,
  syncBinaryFiles: false,
  maxFileBytes: DEFAULT_MAX_FILE_BYTES,
  excludePatterns: [...DEFAULT_EXCLUDE_PATTERNS],
  requireEmailVerifiedInRulesSnippet: false,
  lastSyncTimestamp: null,
  syncManifest: {},
};
