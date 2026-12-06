import { describe, expect, it } from "vitest";
import { buildConflictPath, isPathExcluded } from "../src/utils/pathFilter";

describe("isPathExcluded", () => {
  const patterns = [".obsidian/**", ".trash/**", "**/.DS_Store", "*.tmp"];

  it("matches folder globs and root/nested files", () => {
    expect(isPathExcluded(".obsidian/app.json", patterns)).toBe(true);
    expect(isPathExcluded(".obsidian/plugins/sync/data.json", patterns)).toBe(true);
    expect(isPathExcluded("Notes/.DS_Store", patterns)).toBe(true);
    expect(isPathExcluded(".DS_Store", patterns)).toBe(true);
    expect(isPathExcluded("draft.tmp", patterns)).toBe(true);
    expect(isPathExcluded("Notes/Daily.md", patterns)).toBe(false);
  });
});

describe("buildConflictPath", () => {
  it("formats conflict filename and avoids collisions", () => {
    const date = new Date(2026, 11, 6, 7, 15, 30);
    const first = buildConflictPath("Folder/Note.md", date);
    expect(first).toBe("Folder/Note (conflict 2026-12-06 07-15-30).md");

    const existing = new Set([first]);
    const second = buildConflictPath("Folder/Note.md", date, existing);
    expect(second).toBe("Folder/Note (conflict 2026-12-06 07-15-30 2).md");
  });
});
