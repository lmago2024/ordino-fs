import type { DatabaseSync } from "node:sqlite";
import { validateRelativeDirectory } from "./scanner.js";

interface ScanSession {
  id: string;
  root_path: string;
  status: string;
  started_at: string;
}

interface HashRow {
  sha256: string;
  path: string;
}

export function listScans(database: DatabaseSync): unknown[] {
  return database.prepare(`
    SELECT id, root_path AS rootPath, status, started_at AS startedAt,
           completed_at AS completedAt, entry_count AS entryCount,
           error_count AS errorCount
    FROM scan_sessions ORDER BY started_at DESC
  `).all();
}

export function findScan(database: DatabaseSync, scanId?: string): ScanSession {
  const found = scanId
    ? database.prepare(`
        SELECT id, root_path, status, started_at FROM scan_sessions WHERE id = ?
      `).get(scanId)
    : database.prepare(`
        SELECT id, root_path, status, started_at FROM scan_sessions
        WHERE status = 'completed' ORDER BY started_at DESC LIMIT 1
      `).get();
  if (!found) throw new Error(scanId ? `Scan not found: ${scanId}` : "No completed scans found");
  if (
    typeof found.id !== "string"
    || typeof found.root_path !== "string"
    || typeof found.status !== "string"
    || typeof found.started_at !== "string"
  ) {
    throw new Error("Stored scan session has invalid data");
  }
  const session: ScanSession = {
    id: found.id,
    root_path: found.root_path,
    status: found.status,
    started_at: found.started_at,
  };
  if (session.status !== "completed") {
    throw new Error(`Scan ${session.id} is not complete (status: ${session.status})`);
  }
  return session;
}

export function findDuplicates(database: DatabaseSync, scanId?: string) {
  const session = findScan(database, scanId);
  const groupRows = database.prepare(`
    SELECT sha256, size, COUNT(*) AS copies
    FROM filesystem_entries
    WHERE scan_id = ? AND kind = 'file' AND status = 'ok' AND sha256 IS NOT NULL
    GROUP BY sha256, size
    HAVING COUNT(*) > 1
    ORDER BY copies DESC, sha256
  `).all(session.id);
  const groups = groupRows.map((row) => ({
    sha256: String(row.sha256),
    size: Number(row.size),
    copies: Number(row.copies),
  }));

  const paths = database.prepare(`
    SELECT relative_path AS path FROM filesystem_entries
    WHERE scan_id = ? AND kind = 'file' AND status = 'ok' AND sha256 = ?
    ORDER BY relative_path
  `);
  return {
    scanId: session.id,
    groups: groups.map((group) => ({
      ...group,
      paths: paths.all(session.id, group.sha256).map((row) => String(row.path)),
    })),
  };
}

export function compareDirectories(
  database: DatabaseSync,
  scanId: string,
  directoryA: string,
  directoryB: string,
) {
  const session = findScan(database, scanId);
  const pathA = validateRelativeDirectory(directoryA);
  const pathB = validateRelativeDirectory(directoryB);

  const directoryExists = database.prepare(`
    SELECT 1 FROM filesystem_entries
    WHERE scan_id = ? AND relative_path = ? AND kind = 'directory' AND status = 'ok'
  `);
  for (const path of [pathA, pathB]) {
    if (!directoryExists.get(session.id, path)) {
      throw new Error(`Indexed directory not found: ${path || "."}`);
    }
  }

  const files = database.prepare(`
    SELECT relative_path, parent_path, name, sha256 FROM filesystem_entries
    WHERE scan_id = ? AND kind = 'file' AND status = 'ok' AND sha256 IS NOT NULL
  `).all(session.id) as Array<{
    relative_path: string;
    parent_path: string | null;
    name: string;
    sha256: string;
  }>;
  const within = (parent: string | null, root: string) =>
    parent === (root || null) || (!!root && parent?.startsWith(`${root}/`));
  const filesA = files.filter((file) => within(file.parent_path, pathA));
  const filesB = files.filter((file) => within(file.parent_path, pathB));
  const hashesA = new Set(filesA.map((row) => row.sha256));
  const hashesB = new Set(filesB.map((row) => row.sha256));
  const shared = [...hashesA].filter((hash) => hashesB.has(hash)).sort();
  const unionSize = new Set([...hashesA, ...hashesB]).size;

  const namesA = filesA;
  const namesB = filesB;
  const hashesByName = (rows: typeof namesA) => {
    const result = new Map<string, Set<string>>();
    for (const row of rows) {
      const hashes = result.get(row.name) ?? new Set<string>();
      hashes.add(row.sha256);
      result.set(row.name, hashes);
    }
    return result;
  };
  const byNameA = hashesByName(namesA);
  const byNameB = hashesByName(namesB);
  const conflicts = [...byNameA.keys()]
    .filter((name) => byNameB.has(name)
      && [...byNameA.get(name)!].some((hash) => !byNameB.get(name)!.has(hash)))
    .sort();

  return {
    scanId: session.id,
    directoryA: pathA || ".",
    directoryB: pathB || ".",
    uniqueContentCounts: { a: hashesA.size, b: hashesB.size },
    sharedUniqueContents: shared.length,
    containment: {
      aInB: hashesA.size ? shared.length / hashesA.size : null,
      bInA: hashesB.size ? shared.length / hashesB.size : null,
    },
    jaccard: unionSize ? shared.length / unionSize : null,
    sameNameDifferentContent: conflicts,
    formula: "Each distinct verified SHA-256 counts once; containment is shared/A or shared/B, and Jaccard is shared/union.",
  };
}
