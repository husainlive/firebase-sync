import { describe, expect, it } from "vitest";
import {
  isFirebaseConfigComplete,
  parseFirebaseConfigInput,
} from "../src/utils/configParser";

describe("parseFirebaseConfigInput", () => {
  it("parses strict JSON Firebase config", () => {
    const raw = JSON.stringify({
      apiKey: "AIzaSyTest123",
      authDomain: "my-vault.firebaseapp.com",
      projectId: "my-vault",
      storageBucket: "my-vault.appspot.com",
      messagingSenderId: "123456789",
      appId: "1:123456789:web:abcdef",
    });

    const result = parseFirebaseConfigInput(raw);
    expect(result.error).toBeUndefined();
    expect(result.config).toEqual({
      apiKey: "AIzaSyTest123",
      authDomain: "my-vault.firebaseapp.com",
      projectId: "my-vault",
      storageBucket: "my-vault.appspot.com",
      messagingSenderId: "123456789",
      appId: "1:123456789:web:abcdef",
      databaseId: "(default)",
    });
  });

  it("parses Firebase Console JS snippet with comments, single quotes, and trailing commas", () => {
    const raw = `
      // Your web app's Firebase configuration
      const firebaseConfig = {
        apiKey: 'AIzaSySnippetKey',
        authDomain: "vault-sync.firebaseapp.com",
        projectId: "vault-sync", // comment here
        appId: '1:999:web:xyz',
      };
    `;

    const result = parseFirebaseConfigInput(raw);
    expect(result.error).toBeUndefined();
    expect(result.config?.apiKey).toBe("AIzaSySnippetKey");
    expect(result.config?.projectId).toBe("vault-sync");
    expect(result.config?.databaseId).toBe("(default)");
  });

  it("reports missing required fields", () => {
    const result = parseFirebaseConfigInput(`{ "apiKey": "only-key" }`);
    expect(result.config).toBeUndefined();
    expect(result.error).toContain("authDomain");
    expect(result.error).toContain("projectId");
    expect(result.error).toContain("appId");
  });

  it("validates completeness helper", () => {
    expect(
      isFirebaseConfigComplete({
        apiKey: "a",
        authDomain: "b",
        projectId: "c",
        appId: "d",
      })
    ).toBe(true);
    expect(isFirebaseConfigComplete({ apiKey: "a" })).toBe(false);
  });
});
