import {
  App,
  Notice,
  PluginSettingTab,
  Setting,
  SettingDefinitionItem,
  SettingGroup,
  SettingGroupItem,
} from "obsidian";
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

type ControlKey =
  | "requireEmailVerifiedInRulesSnippet"
  | "deviceName"
  | "autoSyncOnStartup"
  | "autoSyncIntervalMinutes"
  | "syncOnFileChange"
  | "debounceSeconds"
  | "syncBinaryFiles"
  | "maxFileBytesKb"
  | "excludePatternsText";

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

  getControlValue(key: string): unknown {
    switch (key as ControlKey) {
      case "requireEmailVerifiedInRulesSnippet":
        return this.plugin.settings.requireEmailVerifiedInRulesSnippet;
      case "deviceName":
        return this.plugin.settings.deviceName;
      case "autoSyncOnStartup":
        return this.plugin.settings.autoSyncOnStartup;
      case "autoSyncIntervalMinutes":
        return this.plugin.settings.autoSyncIntervalMinutes;
      case "syncOnFileChange":
        return this.plugin.settings.syncOnFileChange;
      case "debounceSeconds":
        return this.plugin.settings.debounceSeconds;
      case "syncBinaryFiles":
        return this.plugin.settings.syncBinaryFiles;
      case "maxFileBytesKb":
        return Math.round(this.plugin.settings.maxFileBytes / 1000);
      case "excludePatternsText":
        return this.plugin.settings.excludePatterns.join("\n");
      default:
        return undefined;
    }
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    switch (key as ControlKey) {
      case "requireEmailVerifiedInRulesSnippet": {
        this.plugin.settings.requireEmailVerifiedInRulesSnippet = Boolean(value);
        await this.plugin.saveSettings();
        this.update();
        break;
      }
      case "deviceName": {
        const str = typeof value === "string" ? value.trim() : "";
        this.plugin.settings.deviceName = str || "My Device";
        await this.plugin.saveSettings();
        break;
      }
      case "autoSyncOnStartup": {
        this.plugin.settings.autoSyncOnStartup = Boolean(value);
        await this.plugin.saveSettings();
        break;
      }
      case "autoSyncIntervalMinutes": {
        const num = typeof value === "number" ? value : Number(value);
        this.plugin.settings.autoSyncIntervalMinutes =
          Number.isFinite(num) && num >= 0 ? Math.trunc(num) : 0;
        await this.plugin.saveSettings();
        this.plugin.restartPeriodicSyncTimer();
        break;
      }
      case "syncOnFileChange": {
        this.plugin.settings.syncOnFileChange = Boolean(value);
        await this.plugin.saveSettings();
        break;
      }
      case "debounceSeconds": {
        const num = typeof value === "number" ? value : Number(value);
        this.plugin.settings.debounceSeconds =
          Number.isFinite(num) && num >= 2 ? Math.trunc(num) : 8;
        await this.plugin.saveSettings();
        break;
      }
      case "syncBinaryFiles": {
        this.plugin.settings.syncBinaryFiles = Boolean(value);
        await this.plugin.saveSettings();
        break;
      }
      case "maxFileBytesKb": {
        const kb = typeof value === "number" ? value : Number(value);
        this.plugin.settings.maxFileBytes = Number.isFinite(kb)
          ? Math.min(DEFAULT_MAX_FILE_BYTES, Math.max(10, Math.trunc(kb)) * 1000)
          : DEFAULT_MAX_FILE_BYTES;
        await this.plugin.saveSettings();
        break;
      }
      case "excludePatternsText": {
        const raw = typeof value === "string" ? value : "";
        this.plugin.settings.excludePatterns = raw
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        await this.plugin.saveSettings();
        break;
      }
    }
  }

  getSettingDefinitions(): SettingDefinitionItem<ControlKey>[] {
    if (!this.draftLoaded) {
      const active = this.plugin.getActiveConfig();
      this.draftConfig = active ? { ...active } : { ...DEFAULT_FIREBASE_CONFIG };
      this.draftLoaded = true;
    }

    const isLocked = this.plugin.isConfigLocked();
    const isEncrypted = this.plugin.hasEncryptedConfig();
    const activeConfig = this.plugin.getActiveConfig();
    const configReady = isFirebaseConfigComplete(activeConfig ?? undefined);
    const user = this.plugin.firebaseService.getCurrentUser();

    return [
      this.buildOverviewGroup(isLocked, isEncrypted, activeConfig, configReady, user),
      this.buildConfigGroup(isLocked, isEncrypted),
      this.buildAuthGroup(isLocked, configReady, user),
      this.buildRulesGroup(),
      this.buildSyncBehaviorGroup(),
    ];
  }

  private buildOverviewGroup(
    isLocked: boolean,
    isEncrypted: boolean,
    activeConfig: FirebaseWebConfig | null,
    configReady: boolean,
    user: ReturnType<FirebaseSyncPlugin["firebaseService"]["getCurrentUser"]>
  ): SettingDefinitionItem<ControlKey> {
    return {
      type: "group",
      id: "overview",
      items: [
        {
          name: "Experimental notice",
          searchable: false,
          render: (setting: Setting) => {
            setting.settingEl.empty();
            setting.settingEl.addClass("fbsync-block-row");
            setting.settingEl.createEl("p", {
              text: "Bring your own Firebase project to privately sync this vault across devices using Firebase Auth and Cloud Firestore.",
              cls: "fbsync-subtitle",
            });
            const disclaimer = setting.settingEl.createDiv({
              cls: "fbsync-disclaimer",
            });
            disclaimer.createSpan({
              text: "Experimental project — use at your own risk. Always keep regular backups of your vault before enabling sync.",
            });
          },
        },
        {
          name: "Connection status",
          searchable: false,
          render: (setting: Setting) => {
            setting.settingEl.empty();
            setting.settingEl.addClass("fbsync-block-row");
            this.renderStatusCard(
              setting.settingEl,
              isLocked,
              isEncrypted,
              activeConfig,
              configReady,
              user
            );
          },
        },
        {
          name: "Quick setup guide",
          aliases: ["setup", "guide", "tutorial"],
          render: (setting: Setting) => {
            setting.settingEl.empty();
            setting.settingEl.addClass("fbsync-block-row");
            this.renderSetupGuideCard(setting.settingEl, configReady, user !== null);
          },
        },
      ],
    };
  }

  private renderStatusCard(
    parentEl: HTMLElement,
    isLocked: boolean,
    isEncrypted: boolean,
    activeConfig: FirebaseWebConfig | null,
    configReady: boolean,
    user: ReturnType<FirebaseSyncPlugin["firebaseService"]["getCurrentUser"]>
  ): void {
    const banner = parentEl.createDiv({ cls: "fbsync-status-card" });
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
            this.update();
          },
          onCleared: () => {
            this.unlockPassword = "";
            this.draftConfig = { ...DEFAULT_FIREBASE_CONFIG };
            this.draftLoaded = true;
            this.confirmingConfigReset = false;
            this.update();
          },
        });
      });
      return;
    }

    const syncBtn = actions.createEl("button", {
      text: "Sync now",
      cls: "mod-cta",
    });
    syncBtn.disabled = !configReady || !user || this.plugin.isSyncing();
    syncBtn.addEventListener("click", () => {
      void (async () => {
        await this.plugin.triggerManualSync();
        this.update();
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
          this.update();
        })();
      });
    }
  }

  private renderSetupGuideCard(
    parentEl: HTMLElement,
    configReady: boolean,
    hasUser: boolean
  ): void {
    const details = parentEl.createEl("details", { cls: "fbsync-guide-details" });
    if (!configReady || !hasUser) {
      details.setAttr("open", "");
    }

    details.createEl("summary", {
      text: "Quick setup guide (Firebase and second device)",
      cls: "fbsync-guide-summary",
    });

    const body = details.createDiv({ cls: "fbsync-guide-body" });

    body.createDiv({
      text: "Step 1: Create your Firebase project",
      cls: "fbsync-guide-step-title",
    });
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

    body.createDiv({
      text: "Step 2: Publish private security rules",
      cls: "fbsync-guide-step-title",
    });
    const step2 = body.createEl("ol");
    step2.createEl("li", {
      text: "Scroll to Secure Firestore rules below and click Copy rules (optionally toggle Require verified email in rules first).",
    });
    step2.createEl("li", {
      text: "In Firebase Console, open Firestore Database -> Rules, paste the rules, and click Publish.",
    });

    body.createDiv({
      text: "Step 3: Encrypt config, connect, and sync",
      cls: "fbsync-guide-step-title",
    });
    const step3 = body.createEl("ol");
    step3.createEl("li", {
      text: "Paste your config under Quick paste Firebase config and click Load snippet (or fill the fields manually).",
    });
    step3.createEl("li", {
      text: "Enter and confirm an Encryption password, then click Encrypt and save config (stored with AES-256-GCM encryption).",
    });
    step3.createEl("li", {
      text: "Enter your email and password under Private account and click Create account (or Sign in).",
    });
    step3.createEl("li", {
      text: "Click Test connection and rules, then Sync now (or run Sync vault now from the command palette).",
    });

    body.createDiv({
      text: "Adding a second device (desktop or mobile)",
      cls: "fbsync-guide-step-title",
    });
    const tip = body.createEl("p", { cls: "fbsync-guide-note" });
    tip.setText(
      "Install this plugin on your second device, enter the same Firebase config with a local encryption password, and sign in with the same email and password. Each user's notes stay strictly isolated under /users/{uid}/files/{fileId}, and concurrent edits preserve both versions via a conflict copy."
    );
  }

  private buildConfigGroup(
    isLocked: boolean,
    isEncrypted: boolean
  ): SettingDefinitionItem<ControlKey> {
    if (isLocked) {
      return {
        type: "group",
        id: "firebase-config-locked",
        heading: "Firebase project configuration (locked)",
        items: [
          {
            name: "Encryption password",
            desc: "Your Firebase configuration is encrypted with AES-256-GCM. Enter your password to unlock it for this session.",
            render: (setting: Setting) => {
              setting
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
                        this.update();
                      } catch (err) {
                        new Notice(
                          err instanceof Error ? err.message : String(err),
                          6000
                        );
                      }
                    });
                });
            },
          },
          {
            name: "Forgot encryption password?",
            desc: "Remove the encrypted Firebase config from this device and restart setup. Your local notes and synced notes in Firebase are not deleted.",
            render: (setting: Setting) => {
              if (!this.confirmingConfigReset) {
                setting.addButton((btn) => {
                  btn
                    .setButtonText("Remove config and restart setup")
                    .setDestructive()
                    .onClick(() => {
                      this.confirmingConfigReset = true;
                      this.update();
                    });
                });
              } else {
                setting
                  .addButton((btn) => {
                    btn.setButtonText("Cancel").onClick(() => {
                      this.confirmingConfigReset = false;
                      this.update();
                    });
                  })
                  .addButton((btn) => {
                    btn
                      .setButtonText("Confirm remove config")
                      .setDestructive()
                      .onClick(async () => {
                        await this.plugin.clearStoredConfig();
                        this.unlockPassword = "";
                        this.confirmingConfigReset = false;
                        this.draftConfig = { ...DEFAULT_FIREBASE_CONFIG };
                        this.draftLoaded = true;
                        new Notice(
                          "Encrypted Firebase config removed. You can now restart setup below."
                        );
                        this.update();
                      });
                  });
              }
            },
          },
        ],
      };
    }

    const makeTextRow = (
      name: string,
      desc: string,
      getValue: () => string,
      placeholder: string,
      onUpdate: (val: string) => void
    ): SettingGroupItem<ControlKey> => ({
      name,
      desc,
      render: (setting: Setting) => {
        setting.addText((text) => {
          text
            .setPlaceholder(placeholder)
            .setValue(getValue())
            .onChange((val) => {
              onUpdate(val.trim());
            });
          text.inputEl.addClass("fbsync-wide-input");
        });
      },
    });

    return {
      type: "group",
      id: "firebase-config",
      heading: "Firebase project configuration",
      items: [
        {
          name: "Quick paste Firebase config",
          desc: "Supports JSON or `const firebaseConfig = { ... };` snippets.",
          render: (setting: Setting) => {
            setting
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
                    new Notice(
                      parsed.error ?? "Failed to parse Firebase config.",
                      6000
                    );
                    return;
                  }
                  this.draftConfig = { ...parsed.config };
                  this.configPasteBuffer = "";
                  new Notice(
                    "Firebase config loaded into fields below. Enter and confirm an encryption password to save."
                  );
                  this.update();
                });
              });
          },
        },
        makeTextRow(
          "API key",
          "Required (`apiKey`).",
          () => this.draftConfig.apiKey,
          "AIzaSy...",
          (val) => {
            this.draftConfig.apiKey = val;
          }
        ),
        makeTextRow(
          "Auth domain",
          "Required (`authDomain`).",
          () => this.draftConfig.authDomain,
          "your-project.firebaseapp.com",
          (val) => {
            this.draftConfig.authDomain = val;
          }
        ),
        makeTextRow(
          "Project ID",
          "Required (`projectId`).",
          () => this.draftConfig.projectId,
          "your-project-id",
          (val) => {
            this.draftConfig.projectId = val;
          }
        ),
        makeTextRow(
          "App ID",
          "Required (`appId`).",
          () => this.draftConfig.appId,
          "1:1234567890:web:abcdef",
          (val) => {
            this.draftConfig.appId = val;
          }
        ),
        makeTextRow(
          "Firestore database ID",
          "Leave as `(default)` unless using a named Firestore database.",
          () => this.draftConfig.databaseId || "(default)",
          "(default)",
          (val) => {
            this.draftConfig.databaseId = val || "(default)";
          }
        ),
        {
          name: "Encryption password",
          desc: "Used with PBKDF2-SHA256 + AES-256-GCM to encrypt your Firebase config in `data.json` (minimum 6 characters). Never saved to disk.",
          render: (setting: Setting) => {
            setting.addText((text) => {
              text
                .setPlaceholder("Enter encryption password")
                .setValue(this.configPassword)
                .onChange((val) => {
                  this.configPassword = val;
                });
              text.inputEl.type = "password";
              text.inputEl.addClass("fbsync-wide-input");
            });
          },
        },
        {
          name: "Confirm encryption password",
          desc: "Re-enter the encryption password to confirm.",
          render: (setting: Setting) => {
            setting.addText((text) => {
              text
                .setPlaceholder("Confirm encryption password")
                .setValue(this.configConfirmPassword)
                .onChange((val) => {
                  this.configConfirmPassword = val;
                });
              text.inputEl.type = "password";
              text.inputEl.addClass("fbsync-wide-input");
            });
          },
        },
        {
          name: "Save encrypted configuration",
          desc: isEncrypted
            ? "Your saved config is currently encrypted with AES-256-GCM. Saving again will re-encrypt with the password above."
            : "Encrypts your API key and project details before writing to `data.json`.",
          render: (setting: Setting) => {
            setting.addButton((btn) => {
              btn
                .setButtonText("Encrypt and save config")
                .setCta()
                .onClick(async () => {
                  if (!isFirebaseConfigComplete(this.draftConfig)) {
                    new Notice(
                      "Please complete all required Firebase config fields.",
                      6000
                    );
                    return;
                  }
                  if (this.configPassword.length < 6) {
                    new Notice(
                      "Encryption password must be at least 6 characters.",
                      6000
                    );
                    return;
                  }
                  if (this.configPassword !== this.configConfirmPassword) {
                    new Notice(
                      "Encryption password and confirmation do not match.",
                      6000
                    );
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
                    this.update();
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

            if (isEncrypted || this.plugin.hasPlaintextConfig()) {
              setting.addButton((btn) => {
                btn
                  .setButtonText("Clear saved config")
                  .setDestructive()
                  .onClick(async () => {
                    await this.plugin.clearStoredConfig();
                    this.draftConfig = { ...DEFAULT_FIREBASE_CONFIG };
                    this.configPassword = "";
                    this.configConfirmPassword = "";
                    new Notice("Saved Firebase configuration cleared.");
                    this.update();
                  });
              });
            }
          },
        },
      ],
    };
  }

  private buildAuthGroup(
    isLocked: boolean,
    configReady: boolean,
    user: ReturnType<FirebaseSyncPlugin["firebaseService"]["getCurrentUser"]>
  ): SettingDefinitionItem<ControlKey> {
    if (isLocked) {
      return {
        type: "group",
        id: "private-account-locked",
        heading: "Private account (email and password)",
        items: [
          {
            name: "Account locked",
            desc: "Unlock your encrypted Firebase configuration above to access your account.",
          },
        ],
      };
    }

    if (!configReady) {
      return {
        type: "group",
        id: "private-account-unconfigured",
        heading: "Private account (email and password)",
        items: [
          {
            name: "Configuration required",
            desc: "Encrypt and save your Firebase project configuration above before signing in or creating an account.",
          },
        ],
      };
    }

    if (user) {
      const items: SettingGroupItem<ControlKey>[] = [
        {
          name: "Signed in",
          desc: `Email: ${user.email ?? "(none)"} | UID: ${user.uid}`,
          render: (setting: Setting) => {
            setting.addButton((btn) => {
              btn.setButtonText("Sign out").onClick(async () => {
                await this.plugin.firebaseService.signOutUser();
                this.plugin.updateStatusFromAuth();
                new Notice("Signed out of Firebase.");
                this.update();
              });
            });
          },
        },
      ];

      if (!user.emailVerified) {
        items.push({
          name: "Email verification",
          desc: "Your email is not verified yet. Send a verification link if you enable `email_verified == true` in your Firestore rules.",
          render: (setting: Setting) => {
            setting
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
                  this.update();
                });
              });
          },
        });
      }

      return {
        type: "group",
        id: "private-account-signed-in",
        heading: "Private account (email and password)",
        items,
      };
    }

    return {
      type: "group",
      id: "private-account-signed-out",
      heading: "Private account (email and password)",
      items: [
        {
          name: "Email",
          desc: "Never stored in plaintext; Firebase Auth refresh token is stored encrypted inside your config envelope.",
          render: (setting: Setting) => {
            setting.addText((text) => {
              text
                .setPlaceholder("you@example.com")
                .setValue(this.emailInput)
                .onChange((val) => {
                  this.emailInput = val;
                });
              text.inputEl.type = "email";
              text.inputEl.addClass("fbsync-wide-input");
            });
          },
        },
        {
          name: "Password",
          desc: "Minimum 6 characters (Firebase Auth requirement).",
          render: (setting: Setting) => {
            setting.addText((text) => {
              text
                .setPlaceholder("••••••••")
                .setValue(this.passwordInput)
                .onChange((val) => {
                  this.passwordInput = val;
                });
              text.inputEl.type = "password";
              text.inputEl.addClass("fbsync-wide-input");
            });
          },
        },
        {
          name: "Authentication",
          desc: "Sign in to an existing account or create a new private sync account.",
          render: (setting: Setting) => {
            setting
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
                    await this.plugin.firebaseService.sendPasswordReset(
                      this.emailInput
                    );
                    new Notice("Password reset email sent if the account exists.");
                  } catch (err) {
                    new Notice(
                      `Password reset error: ${
                        err instanceof Error ? err.message : String(err)
                      }`
                    );
                  }
                });
              });
          },
        },
      ],
    };
  }

  private async handleAuthAction(mode: "signin" | "signup"): Promise<void> {
    if (!this.emailInput.trim() || !this.passwordInput) {
      new Notice("Please enter both email and password.");
      return;
    }
    try {
      if (mode === "signin") {
        await this.plugin.firebaseService.signIn(
          this.emailInput,
          this.passwordInput
        );
        new Notice("Signed in to Firebase!");
      } else {
        await this.plugin.firebaseService.signUp(
          this.emailInput,
          this.passwordInput
        );
        new Notice("Firebase account created and signed in!");
      }
      this.passwordInput = "";
      this.plugin.updateStatusFromAuth();
      this.update();
    } catch (err) {
      new Notice(
        `Authentication failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
        8000
      );
    }
  }

  private buildRulesGroup(): SettingDefinitionItem<ControlKey> {
    const rulesText = getFirestoreRulesText(
      this.plugin.settings.requireEmailVerifiedInRulesSnippet
    );

    return {
      type: "group",
      id: "security-rules",
      heading: "Secure Firestore rules",
      items: [
        {
          name: "Require verified email in rules",
          desc: "Optional extra hardening: blocks sync until the user's email address is verified (`request.auth.token.email_verified == true`).",
          control: {
            type: "toggle",
            key: "requireEmailVerifiedInRulesSnippet",
            defaultValue: false,
          },
        },
        {
          name: "Firestore rules snippet",
          desc: "Copy and publish these rules in Firebase Console -> Firestore Database -> Rules.",
          render: (setting: Setting, _group: SettingGroup) => {
            setting.settingEl.empty();
            setting.settingEl.addClass("fbsync-block-row");

            const rulesContainer = setting.settingEl.createDiv({
              cls: "fbsync-rules-box",
            });
            const rulesHeader = rulesContainer.createDiv({
              cls: "fbsync-rules-header",
            });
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
          },
        },
      ],
    };
  }

  private buildSyncBehaviorGroup(): SettingDefinitionItem<ControlKey> {
    return {
      type: "group",
      id: "sync-behavior",
      heading: "Sync behavior and exclusions",
      items: [
        {
          name: "Device name",
          desc: `Device ID: ${this.plugin.settings.deviceId}`,
          control: {
            type: "text",
            key: "deviceName",
            placeholder: "My Laptop",
            defaultValue: "My Device",
          },
        },
        {
          name: "Auto-sync on startup",
          desc: "Automatically run a sync shortly after Obsidian opens (when config is unlocked).",
          control: {
            type: "toggle",
            key: "autoSyncOnStartup",
            defaultValue: true,
          },
        },
        {
          name: "Periodic auto-sync interval (minutes)",
          desc: "Set to 0 to disable periodic background sync.",
          control: {
            type: "number",
            key: "autoSyncIntervalMinutes",
            min: 0,
            step: 1,
            defaultValue: 5,
          },
        },
        {
          name: "Sync on local file changes",
          desc: "Automatically sync after you create, edit, rename, or delete notes.",
          control: {
            type: "toggle",
            key: "syncOnFileChange",
            defaultValue: true,
          },
        },
        {
          name: "Change debounce delay (seconds)",
          desc: "Wait this many seconds after your last edit before auto-syncing.",
          control: {
            type: "number",
            key: "debounceSeconds",
            min: 2,
            step: 1,
            defaultValue: 8,
          },
        },
        {
          name: "Sync small binary attachments",
          desc: "Also sync non-text attachments (images, PDFs) encoded as base64 within the Firestore document size limit.",
          control: {
            type: "toggle",
            key: "syncBinaryFiles",
            defaultValue: false,
          },
        },
        {
          name: "Max file size (KB)",
          desc: "Files larger than this are skipped (max 700 KB for Firestore-only storage).",
          control: {
            type: "number",
            key: "maxFileBytesKb",
            min: 10,
            max: 700,
            step: 10,
            defaultValue: 700,
          },
        },
        {
          name: "Exclude patterns",
          desc: "Glob patterns (one per line) excluded from sync. Obsidian's config folder is always excluded automatically.",
          control: {
            type: "textarea",
            key: "excludePatternsText",
            placeholder: DEFAULT_EXCLUDE_PATTERNS.join("\n"),
            rows: 4,
            defaultValue: DEFAULT_EXCLUDE_PATTERNS.join("\n"),
          },
        },
        {
          name: "Reset local sync cache",
          desc: "Clears local sync history without deleting any local or remote files. Next sync re-compares everything safely.",
          render: (setting: Setting) => {
            setting.addButton((btn) => {
              btn
                .setButtonText("Reset sync cache")
                .setDestructive()
                .onClick(async () => {
                  this.plugin.settings.syncManifest = {};
                  this.plugin.settings.lastSyncTimestamp = null;
                  await this.plugin.saveSettings();
                  new Notice("Local sync cache cleared.");
                  this.update();
                });
            });
          },
        },
      ],
    };
  }
}
