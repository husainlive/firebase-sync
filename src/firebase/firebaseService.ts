import { requestUrl } from "obsidian";
import {
  FileEncoding,
  FirebaseWebConfig,
  RemoteVaultFile,
  StoredAuthSession,
} from "../types";
import { isFirebaseConfigComplete } from "../utils/configParser";

const IDENTITY_TOOLKIT_BASE = "https://identitytoolkit.googleapis.com/v1";
const SECURE_TOKEN_URL = "https://securetoken.googleapis.com/v1/token";
const FIRESTORE_BASE = "https://firestore.googleapis.com/v1";

export interface AuthUserInfo {
  uid: string;
  email: string | null;
  emailVerified: boolean;
}

export interface UpsertRemoteFileInput {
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

export interface RemoteStore {
  fetchAllFiles(uid: string): Promise<RemoteVaultFile[]>;
  upsertFile(uid: string, file: UpsertRemoteFileInput): Promise<void>;
  registerDevice(
    uid: string,
    deviceId: string,
    deviceName: string,
    platform: string
  ): Promise<void>;
}

interface ActiveSessionState extends StoredAuthSession {
  idToken: string;
  expiresAtMs: number;
}

interface FirestoreFieldValue {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
}

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreFieldValue>;
}

interface FirestoreListResponse {
  documents?: FirestoreDocument[];
  nextPageToken?: string;
}

export class FirebaseService implements RemoteStore {
  private config: FirebaseWebConfig | null = null;
  private session: ActiveSessionState | null = null;
  private onSessionChanged?: (
    user: AuthUserInfo | null,
    storedSession: StoredAuthSession | null
  ) => void;

  isInitialized(): boolean {
    return isFirebaseConfigComplete(this.config ?? undefined);
  }

  getCurrentUser(): AuthUserInfo | null {
    if (!this.session) return null;
    return {
      uid: this.session.uid,
      email: this.session.email,
      emailVerified: this.session.emailVerified,
    };
  }

  getStoredSession(): StoredAuthSession | null {
    if (!this.session) return null;
    return {
      uid: this.session.uid,
      email: this.session.email,
      emailVerified: this.session.emailVerified,
      refreshToken: this.session.refreshToken,
    };
  }

  async initialize(
    config: FirebaseWebConfig,
    restoredSession: StoredAuthSession | null = null,
    onSessionChanged?: (
      user: AuthUserInfo | null,
      storedSession: StoredAuthSession | null
    ) => void
  ): Promise<boolean> {
    this.onSessionChanged = onSessionChanged;

    if (!isFirebaseConfigComplete(config)) {
      await this.dispose();
      return false;
    }

    this.config = {
      apiKey: config.apiKey.trim(),
      authDomain: config.authDomain.trim(),
      projectId: config.projectId.trim(),
      storageBucket: config.storageBucket.trim(),
      messagingSenderId: config.messagingSenderId.trim(),
      appId: config.appId.trim(),
      databaseId: config.databaseId.trim() || "(default)",
    };

    if (restoredSession) {
      this.session = {
        ...restoredSession,
        idToken: "",
        expiresAtMs: 0,
      };
      try {
        await this.ensureFreshIdToken();
        await this.reloadCurrentUser();
      } catch {
        // Keep session metadata only if refresh succeeded; otherwise clear stale session.
        if (!this.session?.idToken) {
          this.session = null;
        }
      }
    } else {
      this.session = null;
    }

    this.notifySessionChanged();
    return true;
  }

  async dispose(): Promise<void> {
    this.config = null;
    this.session = null;
    this.notifySessionChanged();
  }

  async signIn(email: string, password: string): Promise<AuthUserInfo> {
    const cfg = this.requireConfig();
    const data = await this.postJson(
      `${IDENTITY_TOOLKIT_BASE}/accounts:signInWithPassword?key=${encodeURIComponent(
        cfg.apiKey
      )}`,
      {
        email: email.trim(),
        password,
        returnSecureToken: true,
      }
    );

    this.applyAuthResponse(data);
    await this.reloadCurrentUser();
    const user = this.getCurrentUser();
    if (!user) {
      throw new Error("Sign-in succeeded but user session could not be established.");
    }
    return user;
  }

  async signUp(email: string, password: string): Promise<AuthUserInfo> {
    const cfg = this.requireConfig();
    const data = await this.postJson(
      `${IDENTITY_TOOLKIT_BASE}/accounts:signUp?key=${encodeURIComponent(
        cfg.apiKey
      )}`,
      {
        email: email.trim(),
        password,
        returnSecureToken: true,
      }
    );

    this.applyAuthResponse(data);
    await this.reloadCurrentUser();
    const user = this.getCurrentUser();
    if (!user) {
      throw new Error("Account creation succeeded but user session could not be established.");
    }
    return user;
  }

  async signOutUser(): Promise<void> {
    this.session = null;
    this.notifySessionChanged();
  }

  async sendVerificationEmail(): Promise<void> {
    const cfg = this.requireConfig();
    const idToken = await this.ensureFreshIdToken();
    await this.postJson(
      `${IDENTITY_TOOLKIT_BASE}/accounts:sendOobCode?key=${encodeURIComponent(
        cfg.apiKey
      )}`,
      {
        requestType: "VERIFY_EMAIL",
        idToken,
      }
    );
  }

  async reloadCurrentUser(): Promise<AuthUserInfo | null> {
    if (!this.session) return null;
    const cfg = this.requireConfig();
    const idToken = await this.ensureFreshIdToken();
    const data = await this.postJson(
      `${IDENTITY_TOOLKIT_BASE}/accounts:lookup?key=${encodeURIComponent(
        cfg.apiKey
      )}`,
      { idToken }
    );

    const users = data.users;
    if (Array.isArray(users) && users.length > 0 && isRecord(users[0])) {
      const userObj = users[0];
      this.session = {
        ...this.session,
        email:
          typeof userObj.email === "string" ? userObj.email : this.session.email,
        emailVerified: userObj.emailVerified === true,
      };
      this.notifySessionChanged();
    }
    return this.getCurrentUser();
  }

  async sendPasswordReset(email: string): Promise<void> {
    const cfg = this.requireConfig();
    await this.postJson(
      `${IDENTITY_TOOLKIT_BASE}/accounts:sendOobCode?key=${encodeURIComponent(
        cfg.apiKey
      )}`,
      {
        requestType: "PASSWORD_RESET",
        email: email.trim(),
      }
    );
  }

  async testConnection(uid: string): Promise<number> {
    const idToken = await this.ensureFreshIdToken();
    const docsUrl = this.getDatabaseDocumentsUrl();
    const data = await this.requestFirestoreJson(
      "GET",
      `${docsUrl}/users/${encodeURIComponent(uid)}/files?pageSize=1`,
      idToken
    );
    const docs = Array.isArray(data.documents) ? data.documents : [];
    return docs.length;
  }

  async fetchAllFiles(uid: string): Promise<RemoteVaultFile[]> {
    const idToken = await this.ensureFreshIdToken();
    const docsUrl = this.getDatabaseDocumentsUrl();
    const baseCollectionUrl = `${docsUrl}/users/${encodeURIComponent(uid)}/files`;
    const result: RemoteVaultFile[] = [];

    let pageToken: string | undefined;
    do {
      const pageQuery = pageToken
        ? `?pageSize=300&pageToken=${encodeURIComponent(pageToken)}`
        : "?pageSize=300";
      const raw = await this.requestFirestoreJson(
        "GET",
        `${baseCollectionUrl}${pageQuery}`,
        idToken
      );
      const parsed = raw as FirestoreListResponse;
      const documents = Array.isArray(parsed.documents) ? parsed.documents : [];

      for (const docItem of documents) {
        const mapped = mapFirestoreDocumentToVaultFile(docItem);
        if (mapped) {
          result.push(mapped);
        }
      }

      pageToken =
        typeof parsed.nextPageToken === "string" && parsed.nextPageToken.length > 0
          ? parsed.nextPageToken
          : undefined;
    } while (pageToken);

    return result;
  }

  async upsertFile(uid: string, file: UpsertRemoteFileInput): Promise<void> {
    const idToken = await this.ensureFreshIdToken();
    const docsUrl = this.getDatabaseDocumentsUrl();
    const docUrl = `${docsUrl}/users/${encodeURIComponent(
      uid
    )}/files/${encodeURIComponent(file.fileId)}`;

    await this.requestFirestoreJson("PATCH", docUrl, idToken, {
      fields: {
        path: { stringValue: file.path },
        content: { stringValue: file.content },
        encoding: { stringValue: file.encoding },
        contentHash: { stringValue: file.contentHash },
        size: { integerValue: String(Math.max(0, Math.trunc(file.size))) },
        mtime: { integerValue: String(Math.max(0, Math.trunc(file.mtime))) },
        deleted: { booleanValue: file.deleted },
        updatedBy: { stringValue: file.updatedBy },
        updatedAt: { timestampValue: new Date().toISOString() },
        version: { integerValue: String(Math.max(1, Math.trunc(file.version))) },
      },
    });
  }

  async registerDevice(
    uid: string,
    deviceId: string,
    deviceName: string,
    platform: string
  ): Promise<void> {
    const idToken = await this.ensureFreshIdToken();
    const docsUrl = this.getDatabaseDocumentsUrl();
    const safeDeviceId = deviceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
    const safeName = (deviceName.trim() || "Obsidian Device").slice(0, 100);
    const safePlatform = (platform.trim() || "unknown").slice(0, 40);
    const docUrl = `${docsUrl}/users/${encodeURIComponent(
      uid
    )}/devices/${encodeURIComponent(safeDeviceId)}`;

    await this.requestFirestoreJson("PATCH", docUrl, idToken, {
      fields: {
        deviceName: { stringValue: safeName },
        platform: { stringValue: safePlatform },
        lastSeenAt: { timestampValue: new Date().toISOString() },
      },
    });
  }

  private async ensureFreshIdToken(): Promise<string> {
    if (!this.session) {
      throw new Error("You are signed out. Sign in via plugin settings first.");
    }
    if (this.session.idToken && Date.now() < this.session.expiresAtMs - 60_000) {
      return this.session.idToken;
    }

    const cfg = this.requireConfig();
    const response = await requestUrl({
      url: `${SECURE_TOKEN_URL}?key=${encodeURIComponent(cfg.apiKey)}`,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(
        this.session.refreshToken
      )}`,
      throw: false,
    });

    const parsed = parseJsonRecord(response.text);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(extractApiErrorMessage(parsed, response.status));
    }

    const idToken = readStringField(parsed, "id_token");
    const refreshToken = readStringField(parsed, "refresh_token");
    const expiresInSec = Number.parseInt(
      readStringField(parsed, "expires_in") || "3600",
      10
    );

    if (!idToken || !refreshToken) {
      throw new Error("Failed to refresh Firebase authentication token.");
    }

    this.session = {
      ...this.session,
      idToken,
      refreshToken,
      expiresAtMs:
        Date.now() + (Number.isFinite(expiresInSec) ? expiresInSec : 3600) * 1000,
    };
    this.notifySessionChanged();
    return idToken;
  }

  private applyAuthResponse(data: Record<string, unknown>): void {
    const uid = readStringField(data, "localId");
    const idToken = readStringField(data, "idToken");
    const refreshToken = readStringField(data, "refreshToken");
    const email = readStringField(data, "email") || null;
    const expiresInSec = Number.parseInt(
      readStringField(data, "expiresIn") || "3600",
      10
    );

    if (!uid || !idToken || !refreshToken) {
      throw new Error("Invalid authentication response from Firebase.");
    }

    this.session = {
      uid,
      email,
      emailVerified: false,
      refreshToken,
      idToken,
      expiresAtMs:
        Date.now() + (Number.isFinite(expiresInSec) ? expiresInSec : 3600) * 1000,
    };
    this.notifySessionChanged();
  }

  private notifySessionChanged(): void {
    this.onSessionChanged?.(this.getCurrentUser(), this.getStoredSession());
  }

  private async postJson(
    url: string,
    body: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const response = await requestUrl({
      url,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      throw: false,
    });

    const parsed = parseJsonRecord(response.text);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(extractApiErrorMessage(parsed, response.status));
    }
    return parsed;
  }

  private async requestFirestoreJson(
    method: "GET" | "PATCH",
    url: string,
    idToken: string,
    body?: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const response = await requestUrl({
      url,
      method,
      headers: {
        Authorization: `Bearer ${idToken}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      throw: false,
    });

    const parsed = parseJsonRecord(response.text);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(extractApiErrorMessage(parsed, response.status));
    }
    return parsed;
  }

  private getDatabaseDocumentsUrl(): string {
    const cfg = this.requireConfig();
    const projectId = encodeURIComponent(cfg.projectId);
    const databaseId = encodeURIComponent(cfg.databaseId || "(default)");
    return `${FIRESTORE_BASE}/projects/${projectId}/databases/${databaseId}/documents`;
  }

  private requireConfig(): FirebaseWebConfig {
    if (!this.config || !isFirebaseConfigComplete(this.config)) {
      throw new Error("Firebase is not initialized. Save a valid Firebase config first.");
    }
    return this.config;
  }
}

function mapFirestoreDocumentToVaultFile(
  docItem: FirestoreDocument
): RemoteVaultFile | null {
  if (!docItem.name || !docItem.fields) return null;
  const slashIdx = docItem.name.lastIndexOf("/");
  const fileId = slashIdx >= 0 ? docItem.name.slice(slashIdx + 1) : docItem.name;
  const fields = docItem.fields;

  const path = fields.path?.stringValue;
  const content = fields.content?.stringValue;
  const encoding = fields.encoding?.stringValue;
  const contentHash = fields.contentHash?.stringValue;
  const sizeRaw = fields.size?.integerValue;
  const mtimeRaw = fields.mtime?.integerValue;
  const deleted = fields.deleted?.booleanValue;
  const updatedBy = fields.updatedBy?.stringValue;
  const versionRaw = fields.version?.integerValue;

  if (
    typeof path !== "string" ||
    typeof content !== "string" ||
    (encoding !== "utf8" && encoding !== "base64") ||
    typeof contentHash !== "string" ||
    typeof sizeRaw !== "string" ||
    typeof mtimeRaw !== "string" ||
    typeof deleted !== "boolean" ||
    typeof updatedBy !== "string" ||
    typeof versionRaw !== "string"
  ) {
    return null;
  }

  const size = Number.parseInt(sizeRaw, 10);
  const mtime = Number.parseInt(mtimeRaw, 10);
  const version = Number.parseInt(versionRaw, 10);
  if (!Number.isFinite(size) || !Number.isFinite(mtime) || !Number.isFinite(version)) {
    return null;
  }

  return {
    fileId,
    path,
    content,
    encoding,
    contentHash,
    size,
    mtime,
    deleted,
    updatedBy,
    version,
  };
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readStringField(record: Record<string, unknown>, key: string): string {
  const val = record[key];
  return typeof val === "string" ? val : "";
}

function extractApiErrorMessage(
  parsed: Record<string, unknown>,
  status: number
): string {
  const errorObj = parsed.error;
  if (isRecord(errorObj) && typeof errorObj.message === "string") {
    return errorObj.message;
  }
  return `Firebase API error (HTTP ${status})`;
}
