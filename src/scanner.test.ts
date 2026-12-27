import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareDirectories, findDuplicates } from "./analyzer.js";
import { openDatabase } from "./database.js";
import { scanDirectory } from "./scanner.js";

const temporaryDirectories: string[] = [];

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "ordino-test-"));
  temporaryDirectories.push(directory);
  const source = join(directory, "source");
  await mkdir(join(source, "a"), { recursive: true });
  await mkdir(join(source, "b"));
  await writeFile(join(source, "a", "one.txt"), "shared content");
  await writeFile(join(source, "b", "copy.txt"), "shared content");
  await writeFile(join(source, "b", "one.txt"), "different content");
  const database = openDatabase(join(directory, "index.sqlite"));
  return { directory, source, database };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true }),
  ));
});

describe("scan and analysis", () => {
  it("indexes content without changing source files and groups verified duplicates", async () => {
    const { source, database } = await fixture();
    const result = await scanDirectory(database, source);

    expect(result.entryCount).toBe(6);
    expect(await readFile(join(source, "a", "one.txt"), "utf8")).toBe("shared content");
    expect(findDuplicates(database, result.scanId).groups).toEqual([
      expect.objectContaining({
        copies: 2,
        paths: ["a/one.txt", "b/copy.txt"],
      }),
    ]);
    database.close();
  });

  it("explains overlap by unique content and identifies same-name conflicts", async () => {
    const { source, database } = await fixture();
    const result = await scanDirectory(database, source);
    const comparison = compareDirectories(database, result.scanId, "a", "b");

    expect(comparison.uniqueContentCounts).toEqual({ a: 1, b: 2 });
    expect(comparison.sharedUniqueContents).toBe(1);
    expect(comparison.containment).toEqual({ aInB: 1, bInA: 0.5 });
    expect(comparison.jaccard).toBeCloseTo(1 / 2);
    expect(comparison.sameNameDifferentContent).toEqual(["one.txt"]);
    database.close();
  });

  it("refuses traversal paths and only resumes a running scan at its original root", async () => {
    const { source, database } = await fixture();
    const sessionId = "interrupted-session";
    database.prepare(`
      INSERT INTO scan_sessions (id, root_path, status, started_at)
      VALUES (?, ?, 'running', ?)
    `).run(sessionId, source, new Date().toISOString());
    database.prepare(`
      INSERT INTO filesystem_entries
        (scan_id, relative_path, parent_path, name, kind, status)
      VALUES (?, '', NULL, 'source', 'directory', 'pending')
    `).run(sessionId);

    await expect(scanDirectory(database, source, sessionId)).resolves.toMatchObject({
      scanId: sessionId,
      entryCount: 6,
      resumed: true,
    });
    expect(() => compareDirectories(database, sessionId, "../outside", "a"))
      .toThrow("Directory must be a path relative to the scanned root");
    database.close();
  });
});
