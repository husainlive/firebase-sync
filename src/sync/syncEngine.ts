import { RemoteStore } from "../firebase/firebaseService";
import {
  FIRESTORE_SAFE_CONTENT_LIMIT,
  FileEncoding,
  FirebaseSyncSettings,
  LocalSyncRecord,
  RemoteVaultFile,
  SyncSummary,
} from "../types";
import {
  base64ToUint8Array,
  isTextFilePath,
  sha256Hex,
  uint8ArrayToBase64,
  utf8ByteLength,
} from "../utils/crypto";
import {
  buildConflictPath,
  isPathExcluded,
  normalizeVaultPath,
} from "../utils/pathFilter";

export interface VaultFileEntry {
  path: string;
  mtime: number;
  size: number;
}

export interface VaultAdapter {
  listFiles(): Promise<VaultFileEntry[]>;
  readText(path: string): Promise<string>;
  readBinary(path: string): Promise<Uint8Array>;
  writeText(path: string, content: string): Promise<void>;
  writeBinary(path: string, content: Uint8Array): Promise<void>;
  trashFile(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

interface LocalFilePayload {
  path: string;
  fileId: string;
  content: string;
  encoding: FileEncoding;
  contentHash: string;
  size: number;
  mtime: number;
}

export interface SyncExecutionResult {
  summary: SyncSummary;
  updatedManifest: Record<string, LocalSyncRecord>;
}

export class SyncEngine {
  constructor(
    private readonly vault: VaultAdapter,
    private readonly remote: RemoteStore
  ) {}

  async sync(
    uid: string,
    settings: FirebaseSyncSettings,
    platform: string,
    extraExcludePatterns: string[] = []
  ): Promise<SyncExecutionResult> {
    const startTime = Date.now();
    const excludePatterns = [...settings.excludePatterns, ...extraExcludePatterns];
    const summary: SyncSummary = {
      uploaded: 0,
      downloaded: 0,
      deletedLocal: 0,
      deletedRemote: 0,
      conflicts: [],
      skipped: [],
      errors: [],
      durationMs: 0,
    };

    const nextManifest: Record<string, LocalSyncRecord> = {
      ...settings.syncManifest,
    };

    await this.remote.registerDevice(
      uid,
      settings.deviceId,
      settings.deviceName,
      platform
    );

    const [localEntries, remoteList] = await Promise.all([
      this.vault.listFiles(),
      this.remote.fetchAllFiles(uid),
    ]);

    const localMap = new Map<string, VaultFileEntry>();
    const existingLocalPaths = new Set<string>();
    for (const entry of localEntries) {
      const normalized = normalizeVaultPath(entry.path);
      existingLocalPaths.add(normalized);
      if (isPathExcluded(normalized, excludePatterns)) {
        continue;
      }
      localMap.set(normalized, { ...entry, path: normalized });
    }

    const remoteMap = new Map<string, RemoteVaultFile>();
    for (const remoteFile of remoteList) {
      const normalized = normalizeVaultPath(remoteFile.path);
      if (isPathExcluded(normalized, excludePatterns)) {
        continue;
      }
      remoteMap.set(normalized, { ...remoteFile, path: normalized });
    }

    const allPaths = new Set<string>([
      ...localMap.keys(),
      ...remoteMap.keys(),
      ...Object.keys(nextManifest),
    ]);

    const sortedPaths = Array.from(allPaths).sort((a, b) => a.localeCompare(b));

    for (const path of sortedPaths) {
      if (isPathExcluded(path, excludePatterns)) {
        continue;
      }

      const localEntry = localMap.get(path);
      const remoteFile = remoteMap.get(path);
      const baseRecord = nextManifest[path];

      try {
        await this.reconcilePath({
          uid,
          path,
          localEntry,
          remoteFile,
          baseRecord,
          settings,
          existingLocalPaths,
          nextManifest,
          summary,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        summary.errors.push({ path, message });
      }
    }

    summary.durationMs = Date.now() - startTime;
    return { summary, updatedManifest: nextManifest };
  }

  private async reconcilePath(ctx: {
    uid: string;
    path: string;
    localEntry?: VaultFileEntry;
    remoteFile?: RemoteVaultFile;
    baseRecord?: LocalSyncRecord;
    settings: FirebaseSyncSettings;
    existingLocalPaths: Set<string>;
    nextManifest: Record<string, LocalSyncRecord>;
    summary: SyncSummary;
  }): Promise<void> {
    const {
      uid,
      path,
      localEntry,
      remoteFile,
      baseRecord,
      settings,
      existingLocalPaths,
      nextManifest,
      summary,
    } = ctx;

    let localPayload: LocalFilePayload | undefined;
    if (localEntry) {
      const prepared = await this.prepareLocalPayload(localEntry, settings, summary);
      if (!prepared) {
        return;
      }
      localPayload = prepared;
    }

    const hasLocal = Boolean(localPayload);
    const hasActiveRemote = Boolean(remoteFile && !remoteFile.deleted);
    const isRemoteTombstone = Boolean(remoteFile && remoteFile.deleted);

    // 1. Neither local nor active remote exists
    if (!hasLocal && !hasActiveRemote) {
      if (remoteFile && isRemoteTombstone) {
        nextManifest[path] = {
          path,
          fileId: remoteFile.fileId,
          lastSyncedHash: remoteFile.contentHash,
          lastSyncedVersion: remoteFile.version,
          lastSyncedMtime: remoteFile.mtime,
          deleted: true,
        };
      } else {
        delete nextManifest[path];
      }
      return;
    }

    // 2. Local exists, no remote document at all -> initial upload
    if (localPayload && !remoteFile) {
      if (baseRecord && !baseRecord.deleted) {
        // Was previously synced, remote document missing completely -> re-upload as v1
      }
      await this.pushLocalFile(uid, localPayload, 1, settings.deviceId, nextManifest);
      summary.uploaded++;
      return;
    }

    // 3. Local exists, remote is a soft-delete tombstone
    if (localPayload && remoteFile && isRemoteTombstone) {
      const localUnchangedSinceBase =
        baseRecord !== undefined &&
        !baseRecord.deleted &&
        baseRecord.lastSyncedHash === localPayload.contentHash;

      if (localUnchangedSinceBase) {
        await this.vault.trashFile(path);
        existingLocalPaths.delete(path);
        nextManifest[path] = {
          path,
          fileId: remoteFile.fileId,
          lastSyncedHash: remoteFile.contentHash,
          lastSyncedVersion: remoteFile.version,
          lastSyncedMtime: remoteFile.mtime,
          deleted: true,
        };
        summary.deletedLocal++;
        return;
      }

      if (baseRecord?.deleted && baseRecord.lastSyncedVersion === remoteFile.version) {
        // Recreated locally after a synced delete -> resurrect remote
        await this.pushLocalFile(
          uid,
          localPayload,
          remoteFile.version + 1,
          settings.deviceId,
          nextManifest
        );
        summary.uploaded++;
        return;
      }

      // Local was modified (or created independently) while remote deleted it -> keep local and push new version
      await this.pushLocalFile(
        uid,
        localPayload,
        remoteFile.version + 1,
        settings.deviceId,
        nextManifest
      );
      summary.uploaded++;
      return;
    }

    // 4. Local missing, active remote exists
    if (!localPayload && remoteFile && hasActiveRemote) {
      const deletedLocallyAfterSync =
        baseRecord !== undefined &&
        !baseRecord.deleted &&
        baseRecord.lastSyncedVersion === remoteFile.version;

      if (deletedLocallyAfterSync) {
        const emptyHash = await sha256Hex("");
        const nextVersion = remoteFile.version + 1;
        await this.remote.upsertFile(uid, {
          fileId: remoteFile.fileId,
          path,
          content: "",
          encoding: "utf8",
          contentHash: emptyHash,
          size: 0,
          mtime: Date.now(),
          deleted: true,
          updatedBy: settings.deviceId,
          version: nextVersion,
        });
        nextManifest[path] = {
          path,
          fileId: remoteFile.fileId,
          lastSyncedHash: emptyHash,
          lastSyncedVersion: nextVersion,
          lastSyncedMtime: Date.now(),
          deleted: true,
        };
        summary.deletedRemote++;
        return;
      }

      // Either new remote file or remote updated after local deleted -> download remote
      await this.pullRemoteFile(remoteFile, settings, summary, existingLocalPaths, nextManifest);
      return;
    }

    // 5. Both local and active remote exist
    if (localPayload && remoteFile && hasActiveRemote) {
      // Identical content -> converge manifest cleanly
      if (localPayload.contentHash === remoteFile.contentHash) {
        nextManifest[path] = {
          path,
          fileId: remoteFile.fileId,
          lastSyncedHash: remoteFile.contentHash,
          lastSyncedVersion: remoteFile.version,
          lastSyncedMtime: localPayload.mtime,
          deleted: false,
        };
        return;
      }

      const localChanged =
        !baseRecord ||
        baseRecord.deleted ||
        baseRecord.lastSyncedHash !== localPayload.contentHash;
      const remoteChanged =
        !baseRecord ||
        baseRecord.deleted ||
        baseRecord.lastSyncedVersion !== remoteFile.version ||
        baseRecord.lastSyncedHash !== remoteFile.contentHash;

      if (localChanged && !remoteChanged) {
        await this.pushLocalFile(
          uid,
          localPayload,
          remoteFile.version + 1,
          settings.deviceId,
          nextManifest
        );
        summary.uploaded++;
        return;
      }

      if (!localChanged && remoteChanged) {
        await this.pullRemoteFile(remoteFile, settings, summary, existingLocalPaths, nextManifest);
        return;
      }

      // Both changed (or first sync with differing local & remote versions) -> Conflict copy!
      await this.resolveConflictKeepBoth({
        uid,
        localPayload,
        remoteFile,
        settings,
        existingLocalPaths,
        nextManifest,
        summary,
      });
    }
  }

  private async prepareLocalPayload(
    entry: VaultFileEntry,
    settings: FirebaseSyncSettings,
    summary: SyncSummary
  ): Promise<LocalFilePayload | undefined> {
    const isText = isTextFilePath(entry.path);
    if (!isText && !settings.syncBinaryFiles) {
      summary.skipped.push({
        path: entry.path,
        reason: "Binary attachments sync disabled in settings",
      });
      return undefined;
    }

    if (entry.size > settings.maxFileBytes) {
      summary.skipped.push({
        path: entry.path,
        reason: `Exceeds max file size (${Math.round(settings.maxFileBytes / 1000)} KB)`,
      });
      return undefined;
    }

    let content: string;
    let encoding: FileEncoding;
    let byteSize: number;

    if (isText) {
      content = await this.vault.readText(entry.path);
      encoding = "utf8";
      byteSize = utf8ByteLength(content);
    } else {
      const bytes = await this.vault.readBinary(entry.path);
      content = uint8ArrayToBase64(bytes);
      encoding = "base64";
      byteSize = bytes.byteLength;
    }

    if (
      byteSize > settings.maxFileBytes ||
      content.length > FIRESTORE_SAFE_CONTENT_LIMIT ||
      utf8ByteLength(content) > FIRESTORE_SAFE_CONTENT_LIMIT
    ) {
      summary.skipped.push({
        path: entry.path,
        reason: "Encoded content exceeds Firestore 950 KB document safety limit",
      });
      return undefined;
    }

    const [fileId, contentHash] = await Promise.all([
      sha256Hex(entry.path),
      sha256Hex(content),
    ]);

    return {
      path: entry.path,
      fileId,
      content,
      encoding,
      contentHash,
      size: byteSize,
      mtime: entry.mtime,
    };
  }

  private async pushLocalFile(
    uid: string,
    payload: LocalFilePayload,
    version: number,
    deviceId: string,
    nextManifest: Record<string, LocalSyncRecord>
  ): Promise<void> {
    await this.remote.upsertFile(uid, {
      fileId: payload.fileId,
      path: payload.path,
      content: payload.content,
      encoding: payload.encoding,
      contentHash: payload.contentHash,
      size: payload.size,
      mtime: payload.mtime,
      deleted: false,
      updatedBy: deviceId,
      version,
    });

    nextManifest[payload.path] = {
      path: payload.path,
      fileId: payload.fileId,
      lastSyncedHash: payload.contentHash,
      lastSyncedVersion: version,
      lastSyncedMtime: payload.mtime,
      deleted: false,
    };
  }

  private async pullRemoteFile(
    remoteFile: RemoteVaultFile,
    settings: FirebaseSyncSettings,
    summary: SyncSummary,
    existingLocalPaths: Set<string>,
    nextManifest: Record<string, LocalSyncRecord>
  ): Promise<void> {
    if (remoteFile.encoding === "base64" && !settings.syncBinaryFiles) {
      summary.skipped.push({
        path: remoteFile.path,
        reason: "Remote binary file skipped (binary sync disabled)",
      });
      return;
    }

    if (remoteFile.encoding === "utf8") {
      await this.vault.writeText(remoteFile.path, remoteFile.content);
    } else {
      const bytes = base64ToUint8Array(remoteFile.content);
      await this.vault.writeBinary(remoteFile.path, bytes);
    }

    existingLocalPaths.add(remoteFile.path);
    nextManifest[remoteFile.path] = {
      path: remoteFile.path,
      fileId: remoteFile.fileId,
      lastSyncedHash: remoteFile.contentHash,
      lastSyncedVersion: remoteFile.version,
      lastSyncedMtime: remoteFile.mtime,
      deleted: false,
    };
    summary.downloaded++;
  }

  private async resolveConflictKeepBoth(ctx: {
    uid: string;
    localPayload: LocalFilePayload;
    remoteFile: RemoteVaultFile;
    settings: FirebaseSyncSettings;
    existingLocalPaths: Set<string>;
    nextManifest: Record<string, LocalSyncRecord>;
    summary: SyncSummary;
  }): Promise<void> {
    const {
      uid,
      localPayload,
      remoteFile,
      settings,
      existingLocalPaths,
      nextManifest,
      summary,
    } = ctx;

    // Preserve the local version as a conflict copy and apply remote to the primary path,
    // then upload the conflict copy so both devices see both versions cleanly.
    const conflictPath = buildConflictPath(
      localPayload.path,
      new Date(),
      existingLocalPaths
    );

    if (localPayload.encoding === "utf8") {
      await this.vault.writeText(conflictPath, localPayload.content);
    } else {
      await this.vault.writeBinary(
        conflictPath,
        base64ToUint8Array(localPayload.content)
      );
    }
    existingLocalPaths.add(conflictPath);

    const conflictFileId = await sha256Hex(conflictPath);
    await this.remote.upsertFile(uid, {
      fileId: conflictFileId,
      path: conflictPath,
      content: localPayload.content,
      encoding: localPayload.encoding,
      contentHash: localPayload.contentHash,
      size: localPayload.size,
      mtime: localPayload.mtime,
      deleted: false,
      updatedBy: settings.deviceId,
      version: 1,
    });

    nextManifest[conflictPath] = {
      path: conflictPath,
      fileId: conflictFileId,
      lastSyncedHash: localPayload.contentHash,
      lastSyncedVersion: 1,
      lastSyncedMtime: localPayload.mtime,
      deleted: false,
    };

    if (remoteFile.encoding === "utf8") {
      await this.vault.writeText(remoteFile.path, remoteFile.content);
    } else {
      await this.vault.writeBinary(
        remoteFile.path,
        base64ToUint8Array(remoteFile.content)
      );
    }

    nextManifest[remoteFile.path] = {
      path: remoteFile.path,
      fileId: remoteFile.fileId,
      lastSyncedHash: remoteFile.contentHash,
      lastSyncedVersion: remoteFile.version,
      lastSyncedMtime: remoteFile.mtime,
      deleted: false,
    };

    summary.conflicts.push(conflictPath);
    summary.downloaded++;
    summary.uploaded++;
  }
}
