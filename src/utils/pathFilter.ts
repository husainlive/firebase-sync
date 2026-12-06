/**
 * Matches a normalized vault-relative path against simple glob exclude patterns.
 * Supports `*`, `**`, and `?`.
 */
export function isPathExcluded(path: string, patterns: string[]): boolean {
  const normalized = normalizeVaultPath(path);
  for (const rawPattern of patterns) {
    const pattern = normalizeVaultPath(rawPattern.trim());
    if (!pattern) continue;
    if (globToRegExp(pattern).test(normalized)) {
      return true;
    }
  }
  return false;
}

export function normalizeVaultPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\//, "");
}

function globToRegExp(pattern: string): RegExp {
  let regex = "^";
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 3;
          continue;
        }
        regex += ".*";
        i += 2;
        continue;
      }
      regex += "[^/]*";
      i++;
      continue;
    }
    if (ch === "?") {
      regex += "[^/]";
      i++;
      continue;
    }
    if ("\\^$.|+()[]{}".includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
    i++;
  }

  regex += "$";
  return new RegExp(regex);
}

/**
 * Generates a collision-safe conflict filename next to the original note/file.
 */
export function buildConflictPath(
  originalPath: string,
  now: Date = new Date(),
  existingPaths?: Set<string>
): string {
  const normalized = normalizeVaultPath(originalPath);
  const slashIdx = normalized.lastIndexOf("/");
  const dir = slashIdx >= 0 ? normalized.slice(0, slashIdx + 1) : "";
  const fileName = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;

  const dotIdx = fileName.lastIndexOf(".");
  const baseName = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;
  const ext = dotIdx > 0 ? fileName.slice(dotIdx) : "";

  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(
    now.getHours()
  )}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;

  let candidate = `${dir}${baseName} (conflict ${stamp})${ext}`;
  let counter = 2;
  while (existingPaths?.has(candidate)) {
    candidate = `${dir}${baseName} (conflict ${stamp} ${counter})${ext}`;
    counter++;
  }
  return candidate;
}

export function getParentDirectory(path: string): string {
  const normalized = normalizeVaultPath(path);
  const slashIdx = normalized.lastIndexOf("/");
  return slashIdx > 0 ? normalized.slice(0, slashIdx) : "";
}
