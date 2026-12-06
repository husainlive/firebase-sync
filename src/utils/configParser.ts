import { DEFAULT_FIREBASE_CONFIG, FirebaseWebConfig } from "../types";

export interface ParseConfigResult {
  config?: FirebaseWebConfig;
  error?: string;
}

const KNOWN_KEYS = [
  "apiKey",
  "authDomain",
  "projectId",
  "storageBucket",
  "messagingSenderId",
  "appId",
  "databaseId",
] as const;

export function isFirebaseConfigComplete(config: Partial<FirebaseWebConfig> | undefined): boolean {
  if (!config) return false;
  return Boolean(
    config.apiKey?.trim() &&
      config.authDomain?.trim() &&
      config.projectId?.trim() &&
      config.appId?.trim()
  );
}

/**
 * Parses either a strict JSON object or a Firebase Console JS snippet such as:
 * `const firebaseConfig = { apiKey: "...", authDomain: "...", ... };`
 * without using `eval` or `Function`.
 */
export function parseFirebaseConfigInput(raw: string): ParseConfigResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: "Config input is empty." };
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return { error: "Could not find a `{ ... }` Firebase config object." };
  }

  const objectSlice = trimmed.slice(firstBrace, lastBrace + 1);

  // First try strict JSON directly.
  try {
    const parsed = JSON.parse(objectSlice) as Record<string, unknown>;
    return finalizeParsedObject(parsed);
  } catch {
    // Fall back to safe JS object literal extraction.
  }

  // Strip single-line and multi-line comments outside quotes.
  const withoutComments = stripCommentsOutsideStrings(objectSlice);
  const normalizedJson = normalizeJsObjectToJson(withoutComments);

  try {
    const parsed = JSON.parse(normalizedJson) as Record<string, unknown>;
    return finalizeParsedObject(parsed);
  } catch {
    // Final fallback: key-value regex extraction for known Firebase config keys.
    const extracted: Record<string, unknown> = {};
    for (const key of KNOWN_KEYS) {
      const match = withoutComments.match(
        new RegExp(`(?:["']?${key}["']?)\\s*:\\s*(?:"([^"]*)"|'([^']*)')`)
      );
      if (match) {
        extracted[key] = (match[1] ?? match[2] ?? "").trim();
      }
    }
    if (Object.keys(extracted).length > 0) {
      return finalizeParsedObject(extracted);
    }
    return {
      error:
        "Invalid Firebase config format. Paste the JSON or `const firebaseConfig = { ... };` block from Firebase Console.",
    };
  }
}

function finalizeParsedObject(parsed: Record<string, unknown>): ParseConfigResult {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "Firebase config must be an object." };
  }

  const config: FirebaseWebConfig = {
    ...DEFAULT_FIREBASE_CONFIG,
    apiKey: readString(parsed.apiKey),
    authDomain: readString(parsed.authDomain),
    projectId: readString(parsed.projectId),
    storageBucket: readString(parsed.storageBucket),
    messagingSenderId: readString(parsed.messagingSenderId),
    appId: readString(parsed.appId),
    databaseId: readString(parsed.databaseId) || "(default)",
  };

  if (!isFirebaseConfigComplete(config)) {
    const missing: string[] = [];
    if (!config.apiKey) missing.push("apiKey");
    if (!config.authDomain) missing.push("authDomain");
    if (!config.projectId) missing.push("projectId");
    if (!config.appId) missing.push("appId");
    return {
      error: `Missing required Firebase config fields: ${missing.join(", ")}`,
    };
  }

  return { config };
}

function readString(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

function stripCommentsOutsideStrings(input: string): string {
  let out = "";
  let quote: '"' | "'" | null = null;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < input.length) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      while (i < input.length && input[i] !== "\n") {
        i++;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) {
        i++;
      }
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function normalizeJsObjectToJson(input: string): string {
  // Replace single-quoted strings with double-quoted JSON strings.
  let out = "";
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '"') {
      out += ch;
      i++;
      while (i < input.length) {
        const inner = input[i];
        out += inner;
        if (inner === "\\" && i + 1 < input.length) {
          out += input[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (inner === '"') break;
      }
      continue;
    }
    if (ch === "'") {
      let strContent = "";
      i++;
      while (i < input.length) {
        const inner = input[i];
        if (inner === "\\" && i + 1 < input.length) {
          const escaped = input[i + 1];
          strContent += escaped === "'" ? "'" : `\\${escaped}`;
          i += 2;
          continue;
        }
        if (inner === "'") {
          i++;
          break;
        }
        strContent += inner === '"' ? '\\"' : inner;
        i++;
      }
      out += `"${strContent}"`;
      continue;
    }
    out += ch;
    i++;
  }

  // Quote unquoted object keys: `{ apiKey: "..." }` -> `{ "apiKey": "..." }`
  out = out.replace(/([{,]\s*)([a-zA-Z_$][a-zA-Z0-9_$]*)(\s*:)/g, '$1"$2"$3');
  // Remove trailing commas before `}` or `]`.
  out = out.replace(/,\s*([}\]])/g, "$1");
  return out;
}
