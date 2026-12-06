import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type FirebaseSyncPlugin from "../main";
import { getFirestoreRulesText } from "../rules/rulesTemplate";
import {
  DEFAULT_EXCLUDE_PATTERNS,
  DEFAULT_FIREBASE_CONFIG,
  DEFAULT_MAX_FILE_BYTES,
  FirebaseWebConfig,
} from "../types";
import {
  isFirebaseConfigComplete,
  parseFirebaseConfigInput,
} from "../utils/configParser";

export class FirebaseSyncSettingTab extends PluginSettingTab {
  private emailInput = "";
  private passwordInput = "";
  private configPasteBuffer = "";
  private draftConfig: FirebaseWebConfig = { ...DEFAULT_FIREBASE_CONFIG };
  private draftLoaded = false;
  private configPassword = "";
  private configConfirmPassword = "";
  private unlockPassword = "";
  private confirmingConfigReset = false;

  constructor(app: App, private readonly plugin: FirebaseSyncPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("fbsync-settings");

    if (!this.draftLoaded) {
      const active = this.plugin.getActiveConfig();
      this.draftConfig = active ? { ...active } : { ...DEFAULT_FIREBASE_CONFIG };
      this.draftLoaded = true;
    }

    containerEl.createEl("p", {
      text: "Bring your own Firebase project to privately sync this vault across devices using Firebase Auth and Cloud Firestore.",
      cls: "fbsync-subtitle",
    });

    const disclaimer = containerEl.createDiv({ cls: "fbsync-disclaimer" });
    disclaimer.createSpan({
      text: "Experimental project — use at your own risk. Always keep regular backups of your vault before enabling sync.",
    });

    this.renderStatusBanner(containerEl);
    this.renderSetupGuide(containerEl);
    this.renderFirebaseConfigSection(containerEl);
    this.renderAuthSection(containerEl);
    this.renderSecurityRulesSection(containerEl);
    this.renderSyncBehaviorSection(containerEl);
  }

  private renderSetupGuide(containerEl: HTMLElement): void {
    const activeConfig = this.plugin.getActiveConfig();
    const configReady = isFirebaseConfigComplete(activeConfig ?? undefined);
    const user = this.plugin.firebaseService.getCurrentUser();

    const details = containerEl.createEl("details", { cls: "fbsync-guide-details" });
    if (!configReady || !user) {
      details.setAttr("open", "");
    }

    details.createEl("summary", {
      text: "Quick setup guide (Firebase and second device)",
      cls: "fbsync-guide-summary",
    });

    const body = details.createDiv({ cls: "fbsync-guide-body" });

    new Setting(body).setName("Step 1: Create your Firebase project").setHeading();
    const step1 = body.createEl("ol");
    const li1 = step1.createEl("li");
    li1.appendText("Open ");
    li1.createEl("a", {
      text: "Firebase Console",
      href: "https://console.firebase.google.com/",
    });
    li1.appendText(" and create a project (or select an existing one).");
    step1.createEl("li", {
      text: "In Project Overview, click the Web (</>) icon to register a Web App and copy the firebaseConfig snippet.",
    });
    step1.createEl("li", {
      text: "Go to Build -> Authentication -> Sign-in method, enable Email/Password, and save.",
    });
    step1.createEl("li", {
      text: "Go to Build -> Firestore Database and click Create database (Standard or Enterprise edition).",
    });

    new Setting(body).setName("Step 2: Publish private security rules").setHeading();
    const step2 = body.createEl("ol");
    step2.createEl("li", {
      text: "Scroll to Secure Firestore rules below and click Copy rules (optionally toggle Require verified email in rules first).",
    });
    step2.createEl("li", {
      text: "In Firebase Console, open Firestore Database -> Rules, paste the rules, and click Publish.",
    });

    new Setting(body)
      .setName("Step 3: Encrypt config, connect, and sync")
      .setHeading();
    const step3 = body.createEl("ol");
    step3.createEl("li", {
      text: "Paste your config under Quick paste Firebase config and click Load snippet (or fill the fields manually).",
    });
    step3.createEl("li", {
      text: "Enter and confirm an Encryption password, then click Encrypt and save config (your config is stored with AES-256-GCM encryption).",
    });
    step3.createEl("li", {
      text: "Enter your email and password under Private account and click Create account (or Sign in).",
    });
    step3.createEl("li", {
      text: "Click Test connection and rules, then Sync now (or run Sync vault now from the command palette).",
    });

    new Setting(body)
      .setName("Adding a second device (desktop or mobile)")
      .setHeading();
    const tip = body.createEl("p", { cls: "fbsync-guide-note" });
    tip.setText(
      "Install this plugin on your second device, enter the same Firebase config with a local encryption password, and sign in with the same email and password. Each user's notes stay strictly isolated under /users/{uid}/files/{fileId}, and concurrent edits preserve both versions via a conflict copy."
    );
  }

  private renderStatusBanner(containerEl: HTMLElement): void {
    const banner = containerEl.createDiv({ cls: "fbsync-status-card" });
    const isLocked = this.plugin.isConfigLocked();
    const isEncrypted = this.plugin.hasEncryptedConfig();
    const activeConfig = this.plugin.getActiveConfig();
    const configReady = isFirebaseConfigComplete(activeConfig ?? undefined);
    const user = this.plugin.firebaseService.getCurrentUser();

    const statusGrid = banner.createDiv({ cls: "fbsync-status-grid" });

    const configBadge = statusGrid.createDiv({ cls: "fbsync-status-item" });
    configBadge.createSpan({ text: "Firebase config: ", cls: "fbsync-label" });

    if (isLocked) {
      configBadge.createSpan({
        text: "Locked (encrypted)",
        cls: "fbsync-badge fbsync-badge-warn",
      });
    } else if (configReady && isEncrypted) {
      configBadge.createSpan({
        text: `Encrypted and unlocked (${activeConfig?.projectId})`,
        cls: "fbsync-badge fbsync-badge-ok",
      });
    } else if (configReady) {
      configBadge.createSpan({
        text: `Unencrypted (${activeConfig?.projectId}) — set password below to encrypt`,
        cls: "fbsync-badge fbsync-badge-warn",
      });
    } else {
      configBadge.createSpan({
        text: "Not configured",
        cls: "fbsync-badge fbsync-badge-warn",
      });
    }

    const authBadge = statusGrid.createDiv({ cls: "fbsync-status-item" });
    authBadge.createSpan({ text: "Account: ", cls: "fbsync-label" });
    authBadge.createSpan({
      text: user
        ? `${user.email ?? user.uid}${user.emailVerified ? " (verified)" : " (unverified)"}`
        : "Signed out",
      cls: user ? "fbsync-badge fbsync-badge-ok" : "fbsync-badge fbsync-badge-muted",
    });

    const syncBadge = statusGrid.createDiv({ cls: "fbsync-status-item" });
    syncBadge.createSpan({ text: "Last sync: ", cls: "fbsync-label" });
    syncBadge.createSpan({
      text: this.plugin.settings.lastSyncTimestamp
        ? new Date(this.plugin.settings.lastSyncTimestamp).toLocaleString()
        : "Never",
      cls: "fbsync-badge fbsync-badge-muted",
    });

    const actions = banner.createDiv({ cls: "fbsync-status-actions" });

    if (isLocked) {
      const unlockBtn = actions.createEl("button", {
        text: "Unlock config",
        cls: "mod-cta",
      });
      unlockBtn.addEventListener("click", () => {
        this.plugin.openUnlockModal({
          onUnlocked: () => {
            this.draftLoaded = false;
            this.confirmingConfigReset = false;
            this.display();
          },
          onCleared: () => {
            this.unlockPassword = "";
            this.draftConfig = { ...DEFAULT_FIREBASE_CONFIG };
            this.draftLoaded = true;
            this.confirmingConfigReset = false;
            this.display();
          },
        });
      });
    } else {
      const syncBtn = actions.createEl("button", {
        text: "Sync now",
        cls: "mod-cta",
      });
      syncBtn.disabled = !configReady || !user || this.plugin.isSyncing();
      syncBtn.addEventListener("click", () => {
        void (async () => {
          await this.plugin.triggerManualSync();
          this.display();
        })();
      });

      const testBtn = actions.createEl("button", {
        text: "Test connection and rules",
      });
      testBtn.disabled = !configReady || !user;
      testBtn.addEventListener("click", () => {
        if (!user) return;
        void (async () => {
          try {
            await this.plugin.firebaseService.testConnection(user.uid);
            new Notice("Firebase connection & Firestore rules verified!");
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(`Connection/Rules test failed: ${msg}`, 8000);
          }
        })();
      });

      if (isEncrypted) {
        const lockBtn = actions.createEl("button", {
          text: "Lock config",
        });
        lockBtn.addEventListener("click", () => {
          void (async () => {
            await this.plugin.lockConfig();
            this.draftConfig = { ...DEFAULT_FIREBASE_CONFIG };
            this.draftLoaded = false;
            new Notice("Firebase configuration locked.");
            this.display();
          })();
        });
      }
    }
  }

  private renderFirebaseConfigSection(containerEl: HTMLElement): void {
    const isLocked = this.plugin.isConfigLocked();

    if (isLocked) {
      new Setting(containerEl)
        .setName("Firebase project configuration (locked)")
        .setDesc(
          "Your Firebase configuration is encrypted with AES-256-GCM. Enter your password to unlock it for this session."
        )
        .setHeading();

      new Setting(containerEl)
        .setName("Encryption password")
        .setDesc("The password is never saved to disk.")
        .addText((text) => {
          text
            .setPlaceholder("Enter your encryption password")
            .setValue(this.unlockPassword)
            .onChange((val) => {
              this.unlockPassword = val;
            });
          text.inputEl.type = "password";
          text.inputEl.addClass("fbsync-wide-input");
        })
        .addButton((btn) => {
          btn
            .setButtonText("Unlock")
            .setCta()
            .onClick(async () => {
              if (!this.unlockPassword) {
                new Notice("Please enter your encryption password.");
                return;
              }
              try {
                await this.plugin.unlockWithPassword(this.unlockPassword);
                this.unlockPassword = "";
                this.draftLoaded = false;
                new Notice("Firebase configuration unlocked!");
                this.display();
              } catch (err) {
                new Notice(err instanceof Error ? err.message : String(err), 6000);
              }
            });
        });

      const resetSetting = new Setting(containerEl)
        .setName("Forgot encryption password?")
        .setDesc(
          "Remove the encrypted Firebase config from this device and restart setup. Your local notes and synced notes in Firebase are not deleted."
        );

      if (!this.confirmingConfigReset) {
        resetSetting.addButton((btn) => {
          btn
            .setButtonText("Remove config and restart setup")
            .setWarning()
            .onClick(() => {
              this.confirmingConfigReset = true;
              this.display();
            });
        });
      } else {
        resetSetting
          .addButton((btn) => {
            btn.setButtonText("Cancel").onClick(() => {
              this.confirmingConfigReset = false;
              this.display();
            });
          })
          .addButton((btn) => {
            btn
              .setButtonText("Confirm remove config")
              .setWarning()
              .onClick(async () => {
                await this.plugin.clearStoredConfig();
                this.unlockPassword = "";
                this.confirmingConfigReset = false;
                this.draftConfig = { ...DEFAULT_FIREBASE_CONFIG };
                this.draftLoaded = true;
                new Notice(
                  "Encrypted Firebase config removed. You can now restart setup below."
                );
                this.display();
              });
          });
      }
      return;
    }

    new Setting(containerEl)
      .setName("Firebase project configuration")
      .setDesc(
        "Paste your Firebase Web App snippet or enter fields below, then set a password with confirmation to encrypt and save them."
      )
      .setHeading();

    new Setting(containerEl)
      .setName("Quick paste Firebase config")
      .setDesc("Supports JSON or `const firebaseConfig = { ... };` snippets.")
      .addTextArea((text) => {
        text
          .setPlaceholder(
            'const firebaseConfig = {\n  apiKey: "...",\n  authDomain: "...",\n  projectId: "...",\n  appId: "..."\n};'
          )
          .setValue(this.configPasteBuffer)
          .onChange((value) => {
            this.configPasteBuffer = value;
          });
        text.inputEl.rows = 5;
        text.inputEl.addClass("fbsync-textarea-code");
      })
      .addButton((btn) => {
        btn.setButtonText("Load snippet").onClick(() => {
          const parsed = parseFirebaseConfigInput(this.configPasteBuffer);
          if (!parsed.config) {
            new Notice(parsed.error ?? "Failed to parse Firebase config.", 6000);
            return;
          }
          this.draftConfig = { ...parsed.config };
          this.configPasteBuffer = "";
          new Notice(
            "Firebase config loaded into fields below. Enter and confirm an encryption password to save."
          );
          this.display();
        });
      });

    const addConfigField = (
      name: string,
      desc: string,
      value: string,
      placeholder: string,
      onUpdate: (val: string) => void
    ) => {
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addText((text) => {
          text
            .setPlaceholder(placeholder)
            .setValue(value)
            .onChange((val) => {
              onUpdate(val.trim());
            });
          text.inputEl.addClass("fbsync-wide-input");
        });
    };

    addConfigField(
      "API key",
      "Required (`apiKey`).",
      this.draftConfig.apiKey,
      "AIzaSy...",
      (val) => (this.draftConfig.apiKey = val)
    );
    addConfigField(
      "Auth domain",
      "Required (`authDomain`).",
      this.draftConfig.authDomain,
      "your-project.firebaseapp.com",
      (val) => (this.draftConfig.authDomain = val)
    );
    addConfigField(
      "Project ID",
      "Required (`projectId`).",
      this.draftConfig.projectId,
      "your-project-id",
      (val) => (this.draftConfig.projectId = val)
    );
    addConfigField(
      "App ID",
      "Required (`appId`).",
      this.draftConfig.appId,
      "1:1234567890:web:abcdef",
      (val) => (this.draftConfig.appId = val)
    );
    addConfigField(
      "Firestore database ID",
      "Leave as `(default)` unless using a named Firestore database.",
      this.draftConfig.databaseId || "(default)",
      "(default)",
      (val) => (this.draftConfig.databaseId = val || "(default)")
    );

    new Setting(containerEl)
      .setName("Encryption password")
      .setDesc("Used with PBKDF2-SHA256 + AES-256-GCM to encrypt your Firebase config in `data.json` (minimum 6 characters). Never saved to disk.")
      .addText((text) => {
        text
          .setPlaceholder("Enter encryption password")
          .setValue(this.configPassword)
          .onChange((val) => {
            this.configPassword = val;
          });
        text.inputEl.type = "password";
        text.inputEl.addClass("fbsync-wide-input");
      });

    new Setting(containerEl)
      .setName("Confirm encryption password")
      .setDesc("Re-enter the encryption password to confirm.")
      .addText((text) => {
        text
          .setPlaceholder("Confirm encryption password")
          .setValue(this.configConfirmPassword)
          .onChange((val) => {
            this.configConfirmPassword = val;
          });
        text.inputEl.type = "password";
        text.inputEl.addClass("fbsync-wide-input");
      });

    const saveSetting = new Setting(containerEl)
      .setName("Save encrypted configuration")
      .setDesc(
        this.plugin.hasEncryptedConfig()
          ? "Your saved config is currently encrypted with AES-256-GCM. Saving again will re-encrypt with the password above."
          : "Encrypts your API key and project details before writing to `data.json`."
      )
      .addButton((btn) => {
        btn
          .setButtonText("Encrypt and save config")
          .setCta()
          .onClick(async () => {
            if (!isFirebaseConfigComplete(this.draftConfig)) {
              new Notice("Please complete all required Firebase config fields.", 6000);
              return;
            }
            if (this.configPassword.length < 6) {
              new Notice("Encryption password must be at least 6 characters.", 6000);
              return;
            }
            if (this.configPassword !== this.configConfirmPassword) {
              new Notice("Encryption password and confirmation do not match.", 6000);
              return;
            }

            try {
              await this.plugin.encryptAndSaveConfig(
                this.draftConfig,
                this.configPassword
              );
              this.configPassword = "";
              this.configConfirmPassword = "";
              new Notice("Firebase configuration encrypted and saved!");
              this.display();
            } catch (err) {
              new Notice(
                `Failed to encrypt config: ${
                  err instanceof Error ? err.message : String(err)
                }`,
                6000
              );
            }
          });
      });

    if (this.plugin.hasEncryptedConfig() || this.plugin.hasPlaintextConfig()) {
      saveSetting.addButton((btn) => {
        btn
          .setButtonText("Clear saved config")
          .setWarning()
          .onClick(async () => {
            await this.plugin.clearStoredConfig();
            this.draftConfig = { ...DEFAULT_FIREBASE_CONFIG };
            this.configPassword = "";
            this.configConfirmPassword = "";
            new Notice("Saved Firebase configuration cleared.");
            this.display();
          });
      });
    }
  }

  private renderAuthSection(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName("Private account (email and password)")
      .setHeading();

    if (this.plugin.isConfigLocked()) {
      containerEl.createEl("p", {
        text: "Unlock your encrypted Firebase configuration above to access your account.",
        cls: "setting-item-description",
      });
      return;
    }

    const configReady = isFirebaseConfigComplete(this.plugin.getActiveConfig() ?? undefined);
    const user = this.plugin.firebaseService.getCurrentUser();

    if (!configReady) {
      containerEl.createEl("p", {
        text: "Encrypt and save your Firebase project configuration above before signing in or creating an account.",
        cls: "setting-item-description",
      });
      return;
    }

    if (user) {
      new Setting(containerEl)
        .setName("Signed in")
        .setDesc(`Email: ${user.email ?? "(none)"} | UID: ${user.uid}`)
        .addButton((btn) => {
          btn.setButtonText("Sign out").onClick(async () => {
            await this.plugin.firebaseService.signOutUser();
            this.plugin.updateStatusFromAuth();
            new Notice("Signed out of Firebase.");
            this.display();
          });
        });

      if (!user.emailVerified) {
        new Setting(containerEl)
          .setName("Email verification")
          .setDesc(
            "Your email is not verified yet. Send a verification link if you enable `email_verified == true` in your Firestore rules."
          )
          .addButton((btn) => {
            btn.setButtonText("Send verification email").onClick(async () => {
              try {
                await this.plugin.firebaseService.sendVerificationEmail();
                new Notice("Verification email sent! Check your inbox.");
              } catch (err) {
                new Notice(
                  `Failed to send verification email: ${
                    err instanceof Error ? err.message : String(err)
                  }`
                );
              }
            });
          })
          .addButton((btn) => {
            btn.setButtonText("Refresh status").onClick(async () => {
              await this.plugin.firebaseService.reloadCurrentUser();
              this.display();
            });
          });
      }
      return;
    }

    new Setting(containerEl)
      .setName("Email")
      .setDesc("Never stored in plugin data; Firebase Auth manages your session token.")
      .addText((text) => {
        text
          .setPlaceholder("you@example.com")
          .setValue(this.emailInput)
          .onChange((val) => {
            this.emailInput = val;
          });
        text.inputEl.type = "email";
        text.inputEl.addClass("fbsync-wide-input");
      });

    new Setting(containerEl)
      .setName("Password")
      .setDesc("Minimum 6 characters (Firebase Auth requirement).")
      .addText((text) => {
        text
          .setPlaceholder("••••••••")
          .setValue(this.passwordInput)
          .onChange((val) => {
            this.passwordInput = val;
          });
        text.inputEl.type = "password";
        text.inputEl.addClass("fbsync-wide-input");
      });

    new Setting(containerEl)
      .setName("Authentication")
      .setDesc("Sign in to an existing account or create a new private sync account.")
      .addButton((btn) => {
        btn
          .setButtonText("Sign in")
          .setCta()
          .onClick(async () => {
            await this.handleAuthAction("signin");
          });
      })
      .addButton((btn) => {
        btn.setButtonText("Create account").onClick(async () => {
          await this.handleAuthAction("signup");
        });
      })
      .addButton((btn) => {
        btn.setButtonText("Reset password").onClick(async () => {
          if (!this.emailInput.trim()) {
            new Notice("Enter your email address first.");
            return;
          }
          try {
            await this.plugin.firebaseService.sendPasswordReset(this.emailInput);
            new Notice("Password reset email sent if the account exists.");
          } catch (err) {
            new Notice(
              `Password reset error: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        });
      });
  }

  private async handleAuthAction(mode: "signin" | "signup"): Promise<void> {
    if (!this.emailInput.trim() || !this.passwordInput) {
      new Notice("Please enter both email and password.");
      return;
    }
    try {
      if (mode === "signin") {
        await this.plugin.firebaseService.signIn(this.emailInput, this.passwordInput);
        new Notice("Signed in to Firebase!");
      } else {
        await this.plugin.firebaseService.signUp(this.emailInput, this.passwordInput);
        new Notice("Firebase account created and signed in!");
      }
      this.passwordInput = "";
      this.plugin.updateStatusFromAuth();
      this.display();
    } catch (err) {
      new Notice(
        `Authentication failed: ${err instanceof Error ? err.message : String(err)}`,
        8000
      );
    }
  }

  private renderSecurityRulesSection(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName("Secure Firestore rules")
      .setDesc(
        "These rules isolate every user's vault under `/users/{uid}/files/{fileId}` with strict schema, type, size, and version validation."
      )
      .setHeading();

    new Setting(containerEl)
      .setName("Require verified email in rules")
      .setDesc(
        "Optional extra hardening: blocks sync until the user's email address is verified (`request.auth.token.email_verified == true`)."
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.requireEmailVerifiedInRulesSnippet)
          .onChange(async (value) => {
            this.plugin.settings.requireEmailVerifiedInRulesSnippet = value;
            await this.plugin.saveSettings();
            this.display();
          });
      });

    const rulesText = getFirestoreRulesText(
      this.plugin.settings.requireEmailVerifiedInRulesSnippet
    );

    const rulesContainer = containerEl.createDiv({ cls: "fbsync-rules-box" });
    const rulesHeader = rulesContainer.createDiv({ cls: "fbsync-rules-header" });
    rulesHeader.createSpan({
      text: "firestore.rules",
      cls: "fbsync-rules-title",
    });

    const copyBtn = rulesHeader.createEl("button", {
      text: "Copy rules",
      cls: "mod-cta",
    });
    copyBtn.addEventListener("click", () => {
      void (async () => {
        await navigator.clipboard.writeText(rulesText);
        new Notice("Firestore security rules copied to clipboard!");
      })();
    });

    const pre = rulesContainer.createEl("pre", { cls: "fbsync-rules-pre" });
    pre.createEl("code", { text: rulesText });
  }

  private renderSyncBehaviorSection(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName("Sync behavior and exclusions")
      .setHeading();

    new Setting(containerEl)
      .setName("Device name")
      .setDesc(`Device ID: ${this.plugin.settings.deviceId}`)
      .addText((text) => {
        text
          .setPlaceholder("My Laptop")
          .setValue(this.plugin.settings.deviceName)
          .onChange(async (val) => {
            this.plugin.settings.deviceName = val.trim() || "My Device";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Auto-sync on startup")
      .setDesc("Automatically run a sync shortly after Obsidian opens (when config is unlocked).")
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.autoSyncOnStartup)
          .onChange(async (val) => {
            this.plugin.settings.autoSyncOnStartup = val;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Periodic auto-sync interval (minutes)")
      .setDesc("Set to 0 to disable periodic background sync.")
      .addText((text) => {
        text
          .setValue(String(this.plugin.settings.autoSyncIntervalMinutes))
          .onChange(async (val) => {
            const parsed = Number.parseInt(val, 10);
            this.plugin.settings.autoSyncIntervalMinutes =
              Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
            await this.plugin.saveSettings();
            this.plugin.restartPeriodicSyncTimer();
          });
      });

    new Setting(containerEl)
      .setName("Sync on local file changes")
      .setDesc("Automatically sync after you create, edit, rename, or delete notes.")
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.syncOnFileChange)
          .onChange(async (val) => {
            this.plugin.settings.syncOnFileChange = val;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Change debounce delay (seconds)")
      .setDesc("Wait this many seconds after your last edit before auto-syncing.")
      .addText((text) => {
        text
          .setValue(String(this.plugin.settings.debounceSeconds))
          .onChange(async (val) => {
            const parsed = Number.parseInt(val, 10);
            this.plugin.settings.debounceSeconds =
              Number.isFinite(parsed) && parsed >= 2 ? parsed : 8;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Sync small binary attachments")
      .setDesc(
        "Also sync non-text attachments (images, PDFs) encoded as base64 within the Firestore document size limit."
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.syncBinaryFiles)
          .onChange(async (val) => {
            this.plugin.settings.syncBinaryFiles = val;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Max file size (KB)")
      .setDesc("Files larger than this are skipped (max 700 KB for Firestore-only storage).")
      .addText((text) => {
        text
          .setValue(String(Math.round(this.plugin.settings.maxFileBytes / 1000)))
          .onChange(async (val) => {
            const kb = Number.parseInt(val, 10);
            const clampedBytes = Number.isFinite(kb)
              ? Math.min(DEFAULT_MAX_FILE_BYTES, Math.max(10, kb) * 1000)
              : DEFAULT_MAX_FILE_BYTES;
            this.plugin.settings.maxFileBytes = clampedBytes;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Exclude patterns")
      .setDesc("Glob patterns (one per line) excluded from sync.")
      .addTextArea((text) => {
        text
          .setPlaceholder(DEFAULT_EXCLUDE_PATTERNS.join("\n"))
          .setValue(this.plugin.settings.excludePatterns.join("\n"))
          .onChange(async (val) => {
            this.plugin.settings.excludePatterns = val
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean);
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 4;
        text.inputEl.addClass("fbsync-textarea-code");
      });

    new Setting(containerEl)
      .setName("Reset local sync cache")
      .setDesc(
        "Clears local sync history without deleting any local or remote files. Next sync re-compares everything safely."
      )
      .addButton((btn) => {
        btn
          .setButtonText("Reset sync cache")
          .setWarning()
          .onClick(async () => {
            this.plugin.settings.syncManifest = {};
            this.plugin.settings.lastSyncTimestamp = null;
            await this.plugin.saveSettings();
            new Notice("Local sync cache cleared.");
            this.display();
          });
      });
  }
}
