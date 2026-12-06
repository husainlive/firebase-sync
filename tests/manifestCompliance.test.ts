import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

describe("Obsidian Community Plugin manifest compliance", () => {
  const manifest = JSON.parse(
    readFileSync(resolve(process.cwd(), "manifest.json"), "utf8")
  ) as {
    id: string;
    name: string;
    version: string;
    minAppVersion: string;
    description: string;
    author: string;
    isDesktopOnly: boolean;
  };
  const pkg = JSON.parse(
    readFileSync(resolve(process.cwd(), "package.json"), "utf8")
  ) as { version: string };
  const versions = JSON.parse(
    readFileSync(resolve(process.cwd(), "versions.json"), "utf8")
  ) as Record<string, string>;

  it("uses a valid plugin id without forbidden words", () => {
    expect(manifest.id).toMatch(/^[a-z0-9-]+$/);
    expect(manifest.id).not.toContain("obsidian");
    expect(manifest.id.endsWith("plugin")).toBe(false);
  });

  it("uses a compliant description ending with a period", () => {
    expect(manifest.description.length).toBeLessThanOrEqual(250);
    expect(manifest.description.endsWith(".")).toBe(true);
    expect(manifest.description.toLowerCase().startsWith("this is a plugin")).toBe(
      false
    );
  });

  it("keeps manifest, package.json, and versions.json aligned", () => {
    expect(manifest.version).toBe(pkg.version);
    expect(versions[manifest.version]).toBe(manifest.minAppVersion);
  });
});
