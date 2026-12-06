import { App, Modal, Notice, Setting } from "obsidian";
import type FirebaseSyncPlugin from "../main";

export interface UnlockModalCallbacks {
  onUnlocked?: () => Promise<void> | void;
  onCleared?: () => Promise<void> | void;
}

export class UnlockConfigModal extends Modal {
  private password = "";
  private confirmingReset = false;

  constructor(
    app: App,
    private readonly plugin: FirebaseSyncPlugin,
    private readonly callbacks?: UnlockModalCallbacks
  ) {
    super(app);
  }

  onOpen(): void {
    this.render();
  }

  onClose(): void {
    this.password = "";
    this.confirmingReset = false;
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    new Setting(contentEl).setName("Unlock Firebase config").setHeading();

    contentEl.createEl("p", {
      text: "Enter the encryption password you set to unlock your saved Firebase configuration for this session.",
      cls: "setting-item-description",
    });

    new Setting(contentEl)
      .setName("Encryption password")
      .addText((text) => {
        text
          .setPlaceholder("Enter password")
          .setValue(this.password)
          .onChange((val) => {
            this.password = val;
          });
        text.inputEl.type = "password";
        text.inputEl.addEventListener("keydown", (evt) => {
          if (evt.key === "Enter") {
            evt.preventDefault();
            void this.submitUnlock();
          }
        });
        window.setTimeout(() => text.inputEl.focus(), 50);
      });

    if (!this.confirmingReset) {
      new Setting(contentEl)
        .addButton((btn) => {
          btn
            .setButtonText("Forgot password? Remove config")
            .setDestructive()
            .onClick(() => {
              this.confirmingReset = true;
              this.render();
            });
        })
        .addButton((btn) => {
          btn
            .setButtonText("Unlock")
            .setCta()
            .onClick(async () => {
              await this.submitUnlock();
            });
        });
      return;
    }

    contentEl.createEl("p", {
      text: "Removing the saved config clears only the encrypted Firebase settings on this device. Your local notes and remote Firebase data are not deleted. You can restart setup in Settings -> Firebase Sync.",
      cls: "setting-item-description",
    });

    new Setting(contentEl)
      .addButton((btn) => {
        btn.setButtonText("Cancel").onClick(() => {
          this.confirmingReset = false;
          this.render();
        });
      })
      .addButton((btn) => {
        btn
          .setButtonText("Confirm remove and restart setup")
          .setDestructive()
          .onClick(async () => {
            await this.plugin.clearStoredConfig();
            this.password = "";
            new Notice(
              "Encrypted Firebase config removed. Open Settings -> Firebase Sync to restart setup.",
              6000
            );
            this.close();
            await this.callbacks?.onCleared?.();
          });
      });
  }

  private async submitUnlock(): Promise<void> {
    if (!this.password) {
      new Notice("Please enter your encryption password.");
      return;
    }

    try {
      await this.plugin.unlockWithPassword(this.password);
      this.password = "";
      new Notice("Firebase configuration unlocked.");
      this.close();
      await this.callbacks?.onUnlocked?.();
    } catch (err) {
      new Notice(err instanceof Error ? err.message : String(err), 6000);
    }
  }
}
