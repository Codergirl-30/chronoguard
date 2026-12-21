import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { REPO_ROOT, resolveNative, type NativeRunner } from "../../src/repair/native.js";
import { validateProposal } from "../../src/repair/proposal.js";
import { verifySource } from "../../src/repair/source.js";
import { fakeSource, mockProposal, revision } from "./fixtures.js";

const id = "a".repeat(64);
const source = await fakeSource("auth", revision);
const candidate = mockProposal({ ...source, proposalId: id, originalSourceSha256: source.hash });

test("proposal identity binds the revision-backed source hash and exact target", () => {
  assert.deepEqual(validateProposal(candidate, id, source), candidate);
  const invalid = [
    { targetFile: "../src/playground/auth.ts" }, { targetFile: "C:/src/playground/auth.ts" },
    { targetFile: "src/playground/billing.ts" }, { targetFile: "src/playground/../playground/auth.ts" },
    { originalSourceSha256: "b".repeat(64) }, { category: "billing" }, { proposalId: "c".repeat(64) },
    { additional: true }, { replacementSource: "a".repeat(8193) }, { replacementSource: source.source + "\n// no change\n" }
  ];
  for (const override of invalid) assert.throws(() => validateProposal({ ...candidate, ...override }, id, source));
  assert.throws(() => validateProposal(candidate, id, { ...source, source: source.source + "\n" }), /source binding/);
});

test("static inspection rejects host APIs, type/runtime import changes, dynamic evaluation, and new exports", () => {
  const replacements = [
    `import { exec } from "node:child_process";\n${candidate.replacementSource}`,
    `import type { Stats } from "node:fs";\n${candidate.replacementSource}`,
    candidate.replacementSource.replace("return false", "return process.exit(0)"),
    candidate.replacementSource.replace("return false", 'return fetch("https://example.test")'),
    candidate.replacementSource.replace("return false", "return eval('false')"),
    candidate.replacementSource.replace("return false", "return clock.now().constructor('return process')()"),
    candidate.replacementSource.replace("return false", "return clock['constructor']"),
    candidate.replacementSource + "\nexport function unrelated() { return false; }\n",
    candidate.replacementSource + "\nconst sideEffect = Date.now();\n"
  ];
  for (const replacementSource of replacements) assert.throws(() => validateProposal({ ...candidate, replacementSource }, id, source), /permitted static/);
});

test("static inspection preserves comment marker and top-level const restrictions", () => {
  const withPrefix = (prefix: string) => validateProposal({ ...candidate, replacementSource: prefix + candidate.replacementSource }, id, source);
  for (const marker of ["\t/// <reference />", "// @TS-ignore", "// SOURCEmaPPingURL", "// HTTPS://example.test",
    "// -----begin", "// assignedApi-Key\u00a0\t=", "// Authorization\n :", "// password :", "// secret="]) {
    assert.throws(() => withPrefix(`${marker}\n`), /permitted static/);
  }
  assert.throws(() => withPrefix("let limit = 1;\n"), /permitted static/);
  assert.throws(() => withPrefix("var limit = 1;\n"), /permitted static/);
  assert.doesNotThrow(() => withPrefix("const limit = (1 + 2);\n// password policy and api key names\n"));
});

test("Git source verification uses HEAD, staged inventory and blob bytes without executing Git filters", async () => {
  const bytes = Buffer.from(source.source);
  const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  const mockGit = ({ head = revision, index = blob, tree = blob } = {}): NativeRunner => async (_file, args) => {
    let output: string;
    if (args.includes("--show-toplevel")) output = REPO_ROOT;
    else if (args.includes("rev-parse")) output = head;
    else if (args.includes("ls-tree")) output = `100644 blob ${tree}\tsrc/playground/auth.ts\0`;
    else if (args.includes("ls-files")) output = `100644 ${index} 0\tsrc/playground/auth.ts\0`;
    else throw new Error("Unexpected Git command.");
    return { code: 0, signal: null, stdout: Buffer.from(output) };
  };
  assert.deepEqual(await verifySource(REPO_ROOT, "mock-git", "auth", revision, mockGit()), source);
  await assert.rejects(verifySource(REPO_ROOT, "mock-git", "auth", revision, mockGit({ head: "2".repeat(40) })), /does not match Git HEAD/);
  await assert.rejects(verifySource(REPO_ROOT, "mock-git", "auth", revision, mockGit({ index: "2".repeat(40) })), /index or source revision/);
  await assert.rejects(verifySource(REPO_ROOT, "mock-git", "auth", revision, mockGit({ tree: "2".repeat(40) })), /source differs/);
  await assert.rejects(resolveNative("tirion.cmd", "tirion"), /native|absolute/);
});
