import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { getFirestoreRulesText } from "../src/rules/rulesTemplate";

describe("Firestore security rules template", () => {
  it("supports optional email verification toggle and enforces user ownership", () => {
    const standardRules = getFirestoreRulesText(false);
    const strictEmailRules = getFirestoreRulesText(true);
    const repoRules = readFileSync(resolve(process.cwd(), "firestore.rules"), "utf8");

    expect(standardRules).toContain("request.auth.uid == userId");
    expect(standardRules).toContain("allow read, write: if false;");
    expect(strictEmailRules).toContain("request.auth.token.email_verified == true");

    expect(repoRules).toContain("match /users/{userId}");
    expect(repoRules).toContain("match /files/{fileId}");
    expect(repoRules).toContain("request.resource.data.version == resource.data.version + 1");
  });
});
