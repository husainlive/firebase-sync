import { describe, expect, it } from "vitest";
import { RemoteStore, UpsertRemoteFileInput } from "../src/firebase/firebaseService";
import { SyncEngine, VaultAdapter, VaultFileEntry } from "../src/sync/syncEngine";
import {
  DEFAULT_SETTINGS,
  FirebaseSyncSettings,
  RemoteVaultFile,
} from "../src/types";

class InMemoryVault implements VaultAdapter {
  files = new Map<string, { text?: string; binary?: Uint8Array; mtime: number }>();
  trashed: string[] = [];

  setText(path: string, text: string, mtime = Date.now()): void {
    this.files.set(path, { text, mtime });
  }

  setBinary(path: string, binary: Uint8Array, mtime = Date.now()): void {
    this.files.set(path, { binary, mtime });
  }

  async listFiles(): Promise<VaultFileEntry[]> {
    const out: VaultFileEntry[] = [];
    for (const [path, data] of this.files.entries()) {
      const size =
        data.text !== undefined
          ? new TextEncoder().encode(data.text).byteLength
          : data.binary?.byteLength ?? 0;
      out.push({ path, mtime: data.mtime, size });
    }
    return out;
  }

  async readText(path: string): Promise<string> {
    const entry = this.files.get(path);
    if (!entry || entry.text === undefined) throw new Error(`Missing text: ${path}`);
    return entry.text;
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const entry = this.files.get(path);
    if (!entry || !entry.binary) throw new Error(`Missing binary: ${path}`);
    return entry.binary;
  }

  async writeText(path: string, content: string): Promise<void> {
    this.files.set(path, { text: content, mtime: Date.now() });
  }

  async writeBinary(path: string, content: Uint8Array): Promise<void> {
    this.files.set(path, { binary: content, mtime: Date.now() });
  }

  async trashFile(path: string): Promise<void> {
    this.files.delete(path);
    this.trashed.push(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
}

class InMemoryRemoteStore implements RemoteStore {
  files = new Map<string, RemoteVaultFile>();
  devices = new Map<string, { deviceName: string; platform: string }>();

  async fetchAllFiles(_uid: string): Promise<RemoteVaultFile[]> {
    return Array.from(this.files.values());
  }

  async upsertFile(_uid: string, file: UpsertRemoteFileInput): Promise<void> {
    const existing = this.files.get(file.fileId);
    if (existing) {
      // Simulate Firestore rules checks: immutable path + strict version == old + 1
      if (existing.path !== file.path) {
        throw new Error("Firestore rule violation: path is immutable");
      }
      if (file.version !== existing.version + 1) {
        throw new Error(
          `Firestore rule violation: expected version ${existing.version + 1}, got ${file.version}`
        );
      }
    } else if (file.version !== 1) {
      throw new Error(`Firestore rule violation: create must start at version 1`);
    }

    this.files.set(file.fileId, {
      ...file,
    });
  }

  async registerDevice(
    _uid: string,
    deviceId: string,
    deviceName: string,
    platform: string
  ): Promise<void> {
    this.devices.set(deviceId, { deviceName, platform });
  }
}

function makeSettings(deviceId: string): FirebaseSyncSettings {
  return {
    ...DEFAULT_SETTINGS,
    deviceId,
    deviceName: `Device-${deviceId}`,
    syncManifest: {},
  };
}

describe("SyncEngine 3-way synchronization", () => {
  it("uploads new local notes, downloads to second device, and propagates edits and deletes", async () => {
    const remote = new InMemoryRemoteStore();

    const vaultA = new InMemoryVault();
    vaultA.setText("Notes/Hello.md", "# Hello World");
    vaultA.setText(".obsidian/app.json", "{ignored}");
    let settingsA = makeSettings("dev_aaaa1111");
    const engineA = new SyncEngine(vaultA, remote);

    const resA1 = await engineA.sync("user1", settingsA, "desktop", [".obsidian/**"]);
    settingsA = { ...settingsA, syncManifest: resA1.updatedManifest };
    expect(resA1.summary.uploaded).toBe(1);
    expect(resA1.summary.errors).toHaveLength(0);
    expect(remote.files.size).toBe(1);

    // Device B syncs from empty vault -> downloads Notes/Hello.md
    const vaultB = new InMemoryVault();
    let settingsB = makeSettings("dev_bbbb2222");
    const engineB = new SyncEngine(vaultB, remote);

    const resB1 = await engineB.sync("user1", settingsB, "mobile");
    settingsB = { ...settingsB, syncManifest: resB1.updatedManifest };
    expect(resB1.summary.downloaded).toBe(1);
    expect(vaultB.files.get("Notes/Hello.md")?.text).toBe("# Hello World");

    // Device B edits note -> uploads version 2
    vaultB.setText("Notes/Hello.md", "# Hello World\nEdited on mobile");
    const resB2 = await engineB.sync("user1", settingsB, "mobile");
    settingsB = { ...settingsB, syncManifest: resB2.updatedManifest };
    expect(resB2.summary.uploaded).toBe(1);

    // Device A syncs -> receives update
    const resA2 = await engineA.sync("user1", settingsA, "desktop");
    settingsA = { ...settingsA, syncManifest: resA2.updatedManifest };
    expect(resA2.summary.downloaded).toBe(1);
    expect(vaultA.files.get("Notes/Hello.md")?.text).toBe(
      "# Hello World\nEdited on mobile"
    );

    // Device A deletes note -> remote soft-delete tombstone (version 3)
    vaultA.files.delete("Notes/Hello.md");
    const resA3 = await engineA.sync("user1", settingsA, "desktop");
    settingsA = { ...settingsA, syncManifest: resA3.updatedManifest };
    expect(resA3.summary.deletedRemote).toBe(1);

    // Device B syncs -> trashes local note
    const resB3 = await engineB.sync("user1", settingsB, "mobile");
    expect(resB3.summary.deletedLocal).toBe(1);
    expect(vaultB.files.has("Notes/Hello.md")).toBe(false);
    expect(vaultB.trashed).toContain("Notes/Hello.md");
  });

  it("creates a conflict copy and keeps both versions when both devices edit concurrently", async () => {
    const remote = new InMemoryRemoteStore();

    const vaultA = new InMemoryVault();
    vaultA.setText("Journal.md", "Base content");
    let settingsA = makeSettings("dev_aaaa1111");
    const engineA = new SyncEngine(vaultA, remote);
    settingsA.syncManifest = (await engineA.sync("user1", settingsA, "desktop")).updatedManifest;

    const vaultB = new InMemoryVault();
    let settingsB = makeSettings("dev_bbbb2222");
    const engineB = new SyncEngine(vaultB, remote);
    settingsB.syncManifest = (await engineB.sync("user1", settingsB, "mobile")).updatedManifest;

    // Both edit independently before syncing
    vaultA.setText("Journal.md", "Desktop edit");
    vaultB.setText("Journal.md", "Mobile edit");

    // Device A pushes first
    settingsA.syncManifest = (await engineA.sync("user1", settingsA, "desktop")).updatedManifest;

    // Device B syncs -> detects conflict, saves Mobile edit to conflict copy, applies Desktop edit to Journal.md
    const resB = await engineB.sync("user1", settingsB, "mobile");
    expect(resB.summary.conflicts).toHaveLength(1);
    expect(resB.summary.errors).toHaveLength(0);

    const conflictPath = resB.summary.conflicts[0];
    expect(vaultB.files.get("Journal.md")?.text).toBe("Desktop edit");
    expect(vaultB.files.get(conflictPath)?.text).toBe("Mobile edit");

    // Device A syncs -> downloads the conflict copy so both devices see both versions
    const resA2 = await engineA.sync("user1", settingsA, "desktop");
    expect(resA2.summary.downloaded).toBe(1);
    expect(vaultA.files.get(conflictPath)?.text).toBe("Mobile edit");
  });

  it("skips oversized files and supports optional binary base64 sync", async () => {
    const remote = new InMemoryRemoteStore();
    const vault = new InMemoryVault();
    vault.setText("TooBig.md", "x".repeat(800_000));
    vault.setBinary("image.png", new Uint8Array([137, 80, 78, 71]));

    const settings: FirebaseSyncSettings = {
      ...makeSettings("dev_aaaa1111"),
      syncBinaryFiles: true,
    };

    const engine = new SyncEngine(vault, remote);
    const res = await engine.sync("user1", settings, "desktop");
    expect(res.summary.uploaded).toBe(1); // image.png
    expect(res.summary.skipped).toHaveLength(1);
    expect(res.summary.skipped[0].path).toBe("TooBig.md");
  });
});
