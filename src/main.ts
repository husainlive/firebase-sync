import { Notice, Platform, Plugin, TAbstractFile, normalizePath } from "obsidian";
import { FirebaseService } from "./firebase/firebaseService";
import { ObsidianVaultAdapter } from "./sync/obsidianVaultAdapter";
import { SyncEngine } from "./sync/syncEngine";
import {
  DEFAULT_EXCLUDE_PATTERNS,
  DEFAULT_SETTINGS,
  FirebaseSyncSettings,
  FirebaseWebConfig,
  StoredAuthSession,
  SyncStatusState,
  SyncSummary,
} from "./types";
import { FirebaseSyncSettingTab } from "./ui/settingsTab";
import { UnlockConfigModal, UnlockModalCallbacks } from "./ui/unlockModal";
import {
  DecryptedVaultSecrets,
  decryptFirebaseSecrets,
  encryptFirebaseConfig,
  isEncryptedConfigEnvelope,
  reencryptWithSessionKey,
} from "./utils/configCrypto";
import { isFirebaseConfigComplete } from "./utils/configParser";
import { generateDeviceId } from "./utils/crypto";
import { isPathExcluded } from "./utils/pathFilter";

export default class FirebaseSyncPlugin extends Plugin {
  settings: FirebaseSyncSettings = { ...DEFAULT_SETTINGS };
  firebaseService = new FirebaseService();

  private runtimeConfig: FirebaseWebConfig | null = null;
  private runtimeSecrets: DecryptedVaultSecrets | null = null;
  private syncEngine: SyncEngine | null = null;
  private statusBarEl: HTMLElement | null = null;
  private syncing = false;
  private pendingResync = false;
  private persistingSession = false;
  private startupTimer: number | null = null;
  private debounceTimer: number | null = null;
  private periodicTimer: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    const vaultAdapter = new ObsidianVaultAdapter(this.app);
    this.syncEngine = new SyncEngine(vaultAdapter, this.firebaseService);

    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("fbsync-statusbar");
    this.statusBarEl.addEventListener("click", () => {
      if (this.isConfigLocked()) {
        this.openUnlockModal();
      }
    });
    this.setStatus("unconfigured");

    this.addRibbonIcon("refresh-cw", "Sync vault now", () => {
      void this.triggerManualSync();
    });

    this.addCommand({
      id: "sync-now",
      name: "Sync vault now",
      callback: () => {
        void this.triggerManualSync();
      },
    });

    this.addCommand({
      id: "unlock-config",
      name: "Unlock Firebase config",
      callback: () => {
        if (this.isConfigLocked()) {
          this.openUnlockModal();
        } else if (this.hasEncryptedConfig()) {
          new Notice("Firebase configuration is already unlocked.");
        } else {
          new Notice("No encrypted Firebase config is saved yet.");
        }
      },
    });

    this.addSettingTab(new FirebaseSyncSettingTab(this.app, this));

    this.registerVaultWatchers();
    await this.reinitializeFirebase();
    this.restartPeriodicSyncTimer();

    this.app.workspace.onLayoutReady(() => {
      if (this.settings.autoSyncOnStartup) {
        this.startupTimer = window.setTimeout(() => {
          this.startupTimer = null;
          void this.runSync({ silentIfSignedOut: true });
        }, 2500);
      }
    });
  }

  onunload(): void {
    this.clearTimers();
    this.runtimeConfig = null;
    this.runtimeSecrets = null;
    void this.firebaseService.dispose();
  }

  isSyncing(): boolean {
    return this.syncing;
  }

  hasEncryptedConfig(): boolean {
    return isEncryptedConfigEnvelope(this.settings.encryptedFirebaseConfig);
  }

  isConfigLocked(): boolean {
    return (
      this.hasEncryptedConfig() &&
      !isFirebaseConfigComplete(this.runtimeConfig ?? undefined)
    );
  }

  hasPlaintextConfig(): boolean {
    return (
      !this.hasEncryptedConfig() &&
      isFirebaseConfigComplete(this.settings.firebaseConfig ?? undefined)
    );
  }

  getActiveConfig(): FirebaseWebConfig | null {
    if (isFirebaseConfigComplete(this.runtimeConfig ?? undefined)) {
      return this.runtimeConfig;
    }
    if (
      !this.hasEncryptedConfig() &&
      isFirebaseConfigComplete(this.settings.firebaseConfig ?? undefined)
    ) {
      return this.settings.firebaseConfig;
    }
    return null;
  }

  openUnlockModal(callbacks?: UnlockModalCallbacks): void {
    new UnlockConfigModal(this.app, this, callbacks).open();
  }

  async encryptAndSaveConfig(
    config: FirebaseWebConfig,
    password: string
  ): Promise<void> {
    const existingSession = this.firebaseService.getStoredSession();
    const envelope = await encryptFirebaseConfig(config, password, existingSession);
    this.settings.encryptedFirebaseConfig = envelope;
    this.settings.firebaseConfig = null;
    this.runtimeSecrets = await decryptFirebaseSecrets(envelope, password);
    this.runtimeConfig = { ...config };
    await this.saveSettings();
    await this.reinitializeFirebase();
  }

  async unlockWithPassword(password: string): Promise<void> {
    if (!this.settings.encryptedFirebaseConfig) {
      throw new Error("No encrypted Firebase config found.");
    }
    const secrets = await decryptFirebaseSecrets(
      this.settings.encryptedFirebaseConfig,
      password
    );
    this.runtimeSecrets = secrets;
    this.runtimeConfig = secrets.config;
    await this.reinitializeFirebase();
  }

  async lockConfig(): Promise<void> {
    this.runtimeConfig = null;
    this.runtimeSecrets = null;
    await this.firebaseService.dispose();
    this.updateStatusFromAuth();
  }

  async clearStoredConfig(): Promise<void> {
    this.runtimeConfig = null;
    this.runtimeSecrets = null;
    this.settings.encryptedFirebaseConfig = null;
    this.settings.firebaseConfig = null;
    await this.saveSettings();
    await this.firebaseService.dispose();
    this.updateStatusFromAuth();
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<FirebaseSyncSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(loaded ?? {}),
      firebaseConfig: loaded?.encryptedFirebaseConfig
        ? null
        : loaded?.firebaseConfig ?? null,
      encryptedFirebaseConfig: isEncryptedConfigEnvelope(
        loaded?.encryptedFirebaseConfig
      )
        ? loaded.encryptedFirebaseConfig
        : null,
      excludePatterns:
        loaded?.excludePatterns && loaded.excludePatterns.length > 0
          ? loaded.excludePatterns
          : [...DEFAULT_EXCLUDE_PATTERNS],
      syncManifest: loaded?.syncManifest ?? {},
    };

    if (
      !this.settings.encryptedFirebaseConfig &&
      isFirebaseConfigComplete(this.settings.firebaseConfig ?? undefined)
    ) {
      this.runtimeConfig = this.settings.firebaseConfig;
    }

    if (!this.settings.deviceId) {
      this.settings.deviceId = generateDeviceId();
      await this.saveSettings();
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async reinitializeFirebase(): Promise<void> {
    const activeConfig = this.getActiveConfig();
    if (!activeConfig) {
      await this.firebaseService.dispose();
      this.updateStatusFromAuth();
      return;
    }

    const restoredSession =
      this.runtimeSecrets?.authSession ?? this.firebaseService.getStoredSession();

    await this.firebaseService.initialize(
      activeConfig,
      restoredSession,
      (_user, storedSession) => {
        void this.handleSessionUpdate(storedSession);
        this.updateStatusFromAuth();
      }
    );
    this.updateStatusFromAuth();
  }

  private async handleSessionUpdate(
    storedSession: StoredAuthSession | null
  ): Promise<void> {
    if (!this.runtimeSecrets || !this.runtimeConfig || this.persistingSession) {
      return;
    }

    const prevJson = JSON.stringify(this.runtimeSecrets.authSession);
    const nextJson = JSON.stringify(storedSession);
    if (prevJson === nextJson) {
      return;
    }

    this.persistingSession = true;
    try {
      this.runtimeSecrets = {
        ...this.runtimeSecrets,
        authSession: storedSession,
      };
      this.settings.encryptedFirebaseConfig = await reencryptWithSessionKey(
        this.runtimeSecrets,
        this.runtimeConfig,
        storedSession
      );
      await this.saveSettings();
    } finally {
      this.persistingSession = false;
    }
  }

  updateStatusFromAuth(): void {
    if (this.isConfigLocked()) {
      this.setStatus("locked");
      return;
    }
    if (!isFirebaseConfigComplete(this.getActiveConfig() ?? undefined)) {
      this.setStatus("unconfigured");
      return;
    }
    const user = this.firebaseService.getCurrentUser();
    if (!user) {
      this.setStatus("signed-out");
      return;
    }
    if (this.syncing) {
      this.setStatus("syncing");
      return;
    }
    this.setStatus(this.settings.lastSyncTimestamp ? "synced" : "idle");
  }

  restartPeriodicSyncTimer(): void {
    if (this.periodicTimer !== null) {
      window.clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
    const minutes = this.settings.autoSyncIntervalMinutes;
    if (minutes > 0) {
      this.periodicTimer = window.setInterval(() => {
        void this.runSync({ silentIfSignedOut: true });
      }, minutes * 60 * 1000);
      this.registerInterval(this.periodicTimer);
    }
  }

  async triggerManualSync(): Promise<void> {
    if (this.isConfigLocked()) {
      this.openUnlockModal({
        onUnlocked: () => {
          void this.runSync({ silentIfSignedOut: false });
        },
      });
      return;
    }
    await this.runSync({ silentIfSignedOut: false });
  }

  async runSync(options: { silentIfSignedOut: boolean }): Promise<SyncSummary | null> {
    if (this.isConfigLocked()) {
      if (!options.silentIfSignedOut) {
        this.openUnlockModal({
          onUnlocked: () => {
            void this.runSync({ silentIfSignedOut: false });
          },
        });
      }
      this.setStatus("locked");
      return null;
    }

    if (!isFirebaseConfigComplete(this.getActiveConfig() ?? undefined)) {
      if (!options.silentIfSignedOut) {
        new Notice(
          "Firebase Sync: Configure your Firebase project in plugin settings first."
        );
      }
      this.setStatus("unconfigured");
      return null;
    }

    const user = this.firebaseService.getCurrentUser();
    if (!user) {
      if (!options.silentIfSignedOut) {
        new Notice("Firebase Sync: Sign in via plugin settings before syncing.");
      }
      this.setStatus("signed-out");
      return null;
    }

    if (this.syncing) {
      this.pendingResync = true;
      return null;
    }

    if (!this.syncEngine) return null;

    this.syncing = true;
    this.setStatus("syncing");

    try {
      const platform = Platform.isMobile ? "mobile" : "desktop";
      const configDir = normalizePath(this.app.vault.configDir);
      const result = await this.syncEngine.sync(user.uid, this.settings, platform, [
        `${configDir}/**`,
      ]);

      this.settings.syncManifest = result.updatedManifest;
      this.settings.lastSyncTimestamp = Date.now();
      await this.saveSettings();

      const { summary } = result;
      if (summary.errors.length > 0) {
        this.setStatus("error");
        new Notice(
          `Firebase Sync finished with ${summary.errors.length} error(s): ${summary.errors[0].message}`,
          8000
        );
      } else {
        this.setStatus("synced");
        this.notifySummary(summary, options.silentIfSignedOut);
      }
      return summary;
    } catch (err) {
      this.setStatus("error");
      const message = err instanceof Error ? err.message : String(err);
      new Notice(`Firebase Sync failed: ${message}`, 8000);
      return null;
    } finally {
      this.syncing = false;
      if (this.pendingResync) {
        this.pendingResync = false;
        this.scheduleDebouncedSync();
      }
    }
  }

  private notifySummary(summary: SyncSummary, silentIfNoChanges: boolean): void {
    const changed =
      summary.uploaded +
      summary.downloaded +
      summary.deletedLocal +
      summary.deletedRemote +
      summary.conflicts.length;

    if (summary.conflicts.length > 0) {
      new Notice(
        `Firebase Sync: ${summary.conflicts.length} conflict copy created (${summary.conflicts[0]}).`,
        8000
      );
      return;
    }

    if (changed === 0 && silentIfNoChanges) {
      return;
    }

    new Notice(
      `Firebase Sync complete: ↑${summary.uploaded} ↓${summary.downloaded} 🗑${
        summary.deletedLocal + summary.deletedRemote
      }${summary.skipped.length ? ` (skipped ${summary.skipped.length})` : ""}`
    );
  }

  private registerVaultWatchers(): void {
    const onVaultChange = (file: TAbstractFile) => {
      if (this.syncing || !this.settings.syncOnFileChange) return;
      const configDir = normalizePath(this.app.vault.configDir);
      const normalizedPath = normalizePath(file.path);
      if (
        normalizedPath === configDir ||
        normalizedPath.startsWith(`${configDir}/`)
      ) {
        return;
      }
      if (isPathExcluded(normalizedPath, this.settings.excludePatterns)) return;
      this.scheduleDebouncedSync();
    };

    this.registerEvent(this.app.vault.on("create", onVaultChange));
    this.registerEvent(this.app.vault.on("modify", onVaultChange));
    this.registerEvent(this.app.vault.on("delete", onVaultChange));
    this.registerEvent(this.app.vault.on("rename", onVaultChange));
  }

  private scheduleDebouncedSync(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    const delayMs = Math.max(2, this.settings.debounceSeconds) * 1000;
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.runSync({ silentIfSignedOut: true });
    }, delayMs);
  }

  private clearTimers(): void {
    if (this.startupTimer !== null) {
      window.clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.periodicTimer !== null) {
      window.clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  private setStatus(state: SyncStatusState): void {
    if (!this.statusBarEl) return;
    switch (state) {
      case "unconfigured":
        this.statusBarEl.setText("Firebase: Setup needed");
        break;
      case "locked":
        this.statusBarEl.setText("Firebase: Locked (click to unlock)");
        break;
      case "signed-out":
        this.statusBarEl.setText("Firebase: Signed out");
        break;
      case "idle":
        this.statusBarEl.setText("Firebase: Ready");
        break;
      case "syncing":
        this.statusBarEl.setText("Firebase: Syncing...");
        break;
      case "synced": {
        const time = this.settings.lastSyncTimestamp
          ? new Date(this.settings.lastSyncTimestamp).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })
          : "";
        this.statusBarEl.setText(`Firebase: Synced${time ? ` (${time})` : ""}`);
        break;
      }
      case "error":
        this.statusBarEl.setText("Firebase: Sync error");
        break;
    }
  }
}
