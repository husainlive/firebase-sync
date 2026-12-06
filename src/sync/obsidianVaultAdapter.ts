import { App, TFile, normalizePath } from "obsidian";
import { VaultAdapter, VaultFileEntry } from "./syncEngine";
import { getParentDirectory } from "../utils/pathFilter";

export class ObsidianVaultAdapter implements VaultAdapter {
  constructor(private readonly app: App) {}

  async listFiles(): Promise<VaultFileEntry[]> {
    const configPrefix = `${normalizePath(this.app.vault.configDir)}/`;
    const configDir = normalizePath(this.app.vault.configDir);

    return this.app.vault
      .getFiles()
      .map((file) => ({
        path: normalizePath(file.path),
        mtime: file.stat.mtime,
        size: file.stat.size,
      }))
      .filter(
        (entry) =>
          entry.path !== configDir && !entry.path.startsWith(configPrefix)
      );
  }

  async readText(path: string): Promise<string> {
    const file = this.requireFile(path);
    return this.app.vault.read(file);
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const file = this.requireFile(path);
    const buffer = await this.app.vault.readBinary(file);
    return new Uint8Array(buffer);
  }

  async writeText(path: string, content: string): Promise<void> {
    const normalized = normalizePath(path);
    const existing = this.app.vault.getAbstractFileByPath(normalized);
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, content);
      return;
    }
    await this.ensureParentFolders(normalized);
    await this.app.vault.create(normalized, content);
  }

  async writeBinary(path: string, content: Uint8Array): Promise<void> {
    const normalized = normalizePath(path);
    const buffer = content.buffer.slice(
      content.byteOffset,
      content.byteOffset + content.byteLength
    ) as ArrayBuffer;

    const existing = this.app.vault.getAbstractFileByPath(normalized);
    if (existing instanceof TFile) {
      await this.app.vault.modifyBinary(existing, buffer);
      return;
    }
    await this.ensureParentFolders(normalized);
    await this.app.vault.createBinary(normalized, buffer);
  }

  async trashFile(path: string): Promise<void> {
    const normalized = normalizePath(path);
    const existing = this.app.vault.getAbstractFileByPath(normalized);
    if (existing instanceof TFile) {
      await this.app.fileManager.trashFile(existing);
    }
  }

  async exists(path: string): Promise<boolean> {
    const normalized = normalizePath(path);
    return this.app.vault.getAbstractFileByPath(normalized) !== null;
  }

  private requireFile(path: string): TFile {
    const normalized = normalizePath(path);
    const file = this.app.vault.getAbstractFileByPath(normalized);
    if (!(file instanceof TFile)) {
      throw new Error(`File not found in vault: ${normalized}`);
    }
    return file;
  }

  private async ensureParentFolders(filePath: string): Promise<void> {
    const parent = getParentDirectory(filePath);
    if (!parent) return;

    const parts = parent.split("/");
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) {
        try {
          await this.app.vault.createFolder(current);
        } catch {
          // Folder may have been created concurrently.
        }
      }
    }
  }
}
