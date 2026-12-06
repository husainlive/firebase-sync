import { FirebaseApp, deleteApp, getApps, initializeApp } from "firebase/app";
import {
  Auth,
  User,
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  inMemoryPersistence,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  Firestore,
  collection,
  doc,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  terminate,
} from "firebase/firestore";
import { FileEncoding, FirebaseWebConfig, RemoteVaultFile } from "../types";
import { isFirebaseConfigComplete } from "../utils/configParser";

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

const APP_NAME = "firebase-sync";

export class FirebaseService implements RemoteStore {
  private app: FirebaseApp | null = null;
  private auth: Auth | null = null;
  private db: Firestore | null = null;
  private activeConfigSignature = "";
  private authUnsubscribe: (() => void) | null = null;

  isInitialized(): boolean {
    return Boolean(this.app && this.auth && this.db);
  }

  getCurrentUser(): AuthUserInfo | null {
    const user = this.auth?.currentUser;
    if (!user) return null;
    return toAuthUserInfo(user);
  }

  async initialize(
    config: FirebaseWebConfig,
    onUserChanged?: (user: AuthUserInfo | null) => void
  ): Promise<boolean> {
    if (!isFirebaseConfigComplete(config)) {
      await this.dispose();
      onUserChanged?.(null);
      return false;
    }

    const signature = JSON.stringify({
      apiKey: config.apiKey,
      authDomain: config.authDomain,
      projectId: config.projectId,
      storageBucket: config.storageBucket,
      messagingSenderId: config.messagingSenderId,
      appId: config.appId,
      databaseId: config.databaseId || "(default)",
    });

    if (this.app && this.activeConfigSignature === signature) {
      return true;
    }

    await this.dispose();

    const existing = getApps().find((candidate) => candidate.name === APP_NAME);
    if (existing) {
      await deleteApp(existing);
    }

    const firebaseConfig: Record<string, string> = {
      apiKey: config.apiKey.trim(),
      authDomain: config.authDomain.trim(),
      projectId: config.projectId.trim(),
      appId: config.appId.trim(),
    };
    if (config.storageBucket.trim()) {
      firebaseConfig.storageBucket = config.storageBucket.trim();
    }
    if (config.messagingSenderId.trim()) {
      firebaseConfig.messagingSenderId = config.messagingSenderId.trim();
    }

    this.app = initializeApp(firebaseConfig, APP_NAME);

    try {
      this.auth = initializeAuth(this.app, {
        persistence: [
          indexedDBLocalPersistence,
          browserLocalPersistence,
          inMemoryPersistence,
        ],
      });
    } catch {
      this.auth = getAuth(this.app);
    }

    const databaseId = config.databaseId.trim();
    this.db =
      databaseId && databaseId !== "(default)"
        ? getFirestore(this.app, databaseId)
        : getFirestore(this.app);

    this.activeConfigSignature = signature;

    if (onUserChanged) {
      this.authUnsubscribe = onAuthStateChanged(this.auth, (user) => {
        onUserChanged(user ? toAuthUserInfo(user) : null);
      });
    }

    return true;
  }

  async dispose(): Promise<void> {
    if (this.authUnsubscribe) {
      this.authUnsubscribe();
      this.authUnsubscribe = null;
    }
    if (this.db) {
      try {
        await terminate(this.db);
      } catch {
        // Ignore terminate errors if Firestore was idle or already closed.
      }
      this.db = null;
    }
    this.auth = null;
    if (this.app) {
      try {
        await deleteApp(this.app);
      } catch {
        // Ignore cleanup errors.
      }
      this.app = null;
    }
    this.activeConfigSignature = "";
  }

  async signIn(email: string, password: string): Promise<AuthUserInfo> {
    const auth = this.requireAuth();
    const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
    return toAuthUserInfo(credential.user);
  }

  async signUp(email: string, password: string): Promise<AuthUserInfo> {
    const auth = this.requireAuth();
    const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
    return toAuthUserInfo(credential.user);
  }

  async signOutUser(): Promise<void> {
    if (!this.auth) return;
    await signOut(this.auth);
  }

  async sendVerificationEmail(): Promise<void> {
    const auth = this.requireAuth();
    if (!auth.currentUser) {
      throw new Error("No user is currently signed in.");
    }
    await sendEmailVerification(auth.currentUser);
  }

  async reloadCurrentUser(): Promise<AuthUserInfo | null> {
    if (!this.auth?.currentUser) return null;
    await this.auth.currentUser.reload();
    return toAuthUserInfo(this.auth.currentUser);
  }

  async sendPasswordReset(email: string): Promise<void> {
    const auth = this.requireAuth();
    await sendPasswordResetEmail(auth, email.trim());
  }

  async testConnection(uid: string): Promise<number> {
    const db = this.requireDb();
    const filesCol = collection(db, "users", uid, "files");
    const snap = await getDocs(query(filesCol, limit(1)));
    return snap.size;
  }

  async fetchAllFiles(uid: string): Promise<RemoteVaultFile[]> {
    const db = this.requireDb();
    const filesCol = collection(db, "users", uid, "files");
    const snapshot = await getDocs(filesCol);
    const result: RemoteVaultFile[] = [];

    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      if (
        typeof data.path === "string" &&
        typeof data.content === "string" &&
        (data.encoding === "utf8" || data.encoding === "base64") &&
        typeof data.contentHash === "string" &&
        typeof data.size === "number" &&
        typeof data.mtime === "number" &&
        typeof data.deleted === "boolean" &&
        typeof data.updatedBy === "string" &&
        typeof data.version === "number"
      ) {
        result.push({
          fileId: docSnap.id,
          path: data.path,
          content: data.content,
          encoding: data.encoding,
          contentHash: data.contentHash,
          size: data.size,
          mtime: data.mtime,
          deleted: data.deleted,
          updatedBy: data.updatedBy,
          version: data.version,
        });
      }
    });

    return result;
  }

  async upsertFile(uid: string, file: UpsertRemoteFileInput): Promise<void> {
    const db = this.requireDb();
    const fileDocRef = doc(db, "users", uid, "files", file.fileId);
    await setDoc(fileDocRef, {
      path: file.path,
      content: file.content,
      encoding: file.encoding,
      contentHash: file.contentHash,
      size: Math.max(0, Math.trunc(file.size)),
      mtime: Math.max(0, Math.trunc(file.mtime)),
      deleted: file.deleted,
      updatedBy: file.updatedBy,
      updatedAt: serverTimestamp(),
      version: Math.max(1, Math.trunc(file.version)),
    });
  }

  async registerDevice(
    uid: string,
    deviceId: string,
    deviceName: string,
    platform: string
  ): Promise<void> {
    const db = this.requireDb();
    const safeDeviceId = deviceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
    const safeName = (deviceName.trim() || "Obsidian Device").slice(0, 100);
    const safePlatform = (platform.trim() || "unknown").slice(0, 40);
    const deviceDocRef = doc(db, "users", uid, "devices", safeDeviceId);
    await setDoc(deviceDocRef, {
      deviceName: safeName,
      platform: safePlatform,
      lastSeenAt: serverTimestamp(),
    });
  }

  private requireAuth(): Auth {
    if (!this.auth) {
      throw new Error("Firebase is not initialized. Save a valid Firebase config first.");
    }
    return this.auth;
  }

  private requireDb(): Firestore {
    if (!this.db) {
      throw new Error("Firestore is not initialized. Save a valid Firebase config first.");
    }
    return this.db;
  }
}

function toAuthUserInfo(user: User): AuthUserInfo {
  return {
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
  };
}
