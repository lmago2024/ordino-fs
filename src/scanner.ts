import { createReadStream } from "node:fs";
import { lstat, opendir, readlink, realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, isAbsolute, resolve, sep } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { transaction } from "./database.js";

interface ScanSession {
  id: string;
  root_path: string;
  status: "running" | "completed";
}

interface PendingDirectory {
  relative_path: string;
}

export interface ScanResult {
  scanId: string;
  rootPath: string;
  entryCount: number;
  errorCount: number;
  resumed: boolean;
}

function portablePath(path: string): string {
  return path.split(sep).join("/");
}

function absolutePath(rootPath: string, relativePath: string): string {
  return relativePath === "" ? rootPath : resolve(rootPath, ...relativePath.split("/"));
}

function sha256File(filename: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filename);
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

function setEntryError(
  database: DatabaseSync,
  scanId: string,
  relativePath: string,
  error: unknown,
): void {
  const message = error instanceof Error ? error.message : String(error);
  database.prepare(`
    UPDATE filesystem_entries SET status = 'error', error = ?
    WHERE scan_id = ? AND relative_path = ?
  `).run(message, scanId, relativePath);
}

export async function scanDirectory(
  database: DatabaseSync,
  sourcePath: string,
  resumeId?: string,
  excludedPaths: string[] = [],
): Promise<ScanResult> {
  const rootPath = await realpath(sourcePath);
  const excluded = new Set(excludedPaths.map((path) => {
    const absolute = resolve(path);
    return process.platform === "win32" ? absolute.toLowerCase() : absolute;
  }));
  const isExcluded = (path: string) => {
    const absolute = resolve(path);
    return excluded.has(process.platform === "win32" ? absolute.toLowerCase() : absolute);
  };
  if (!(await stat(rootPath)).isDirectory()) {
    throw new Error(`Scan root is not a directory: ${sourcePath}`);
  }

  let session: ScanSession;
  const resumed = resumeId !== undefined;
  if (resumeId) {
    const found = database.prepare(`
      SELECT id, root_path, status FROM scan_sessions WHERE id = ?
    `).get(resumeId) as ScanSession | undefined;
    if (!found) throw new Error(`Scan session not found: ${resumeId}`);
    if (found.root_path !== rootPath) {
      throw new Error(`Resume root does not match scan ${resumeId}`);
    }
    if (found.status !== "running") {
      throw new Error(`Scan ${resumeId} is not resumable (status: ${found.status})`);
    }
    session = found;
  } else {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    const insertSession = database.prepare(`
      INSERT INTO scan_sessions (id, root_path, status, started_at)
      VALUES (?, ?, 'running', ?)
    `);
    const insertRoot = database.prepare(`
      INSERT INTO filesystem_entries
        (scan_id, relative_path, parent_path, name, kind, status)
      VALUES (?, '', NULL, ?, 'directory', 'pending')
    `);
    transaction(database, () => {
      insertSession.run(id, rootPath, startedAt);
      insertRoot.run(id, basename(rootPath) || rootPath);
    });
    session = { id, root_path: rootPath, status: "running" };
  }

  const insertEntry = database.prepare(`
    INSERT INTO filesystem_entries
      (scan_id, relative_path, parent_path, name, kind, status, size,
       modified_at, mode, sha256, link_target, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(scan_id, relative_path) DO UPDATE SET
      parent_path = excluded.parent_path,
      name = excluded.name,
      kind = excluded.kind,
      status = excluded.status,
      size = excluded.size,
      modified_at = excluded.modified_at,
      mode = excluded.mode,
      sha256 = excluded.sha256,
      link_target = excluded.link_target,
      error = excluded.error
  `);
  const pending = database.prepare(`
    SELECT relative_path FROM filesystem_entries
    WHERE scan_id = ? AND kind = 'directory' AND status = 'pending'
    ORDER BY relative_path
  `);
  const markChildrenMissing = database.prepare(`
    UPDATE filesystem_entries SET status = 'missing', error = 'No longer present during scan'
    WHERE scan_id = ? AND parent_path = ?
  `);
  const finishDirectory = database.prepare(`
    UPDATE filesystem_entries SET status = 'ok'
    WHERE scan_id = ? AND relative_path = ?
  `);
  const entriesTransaction = (entries: SQLInputValue[][]) => transaction(database, () => {
    for (const entry of entries) insertEntry.run(...entry);
  });

  while (true) {
    const directory = pending.get(session.id) as PendingDirectory | undefined;
    if (!directory) break;

    const fullDirectoryPath = absolutePath(rootPath, directory.relative_path);
    let handle;
    try {
      handle = await opendir(fullDirectoryPath);
    } catch (error) {
      setEntryError(database, session.id, directory.relative_path, error);
      continue;
    }

    markChildrenMissing.run(session.id, directory.relative_path);
    const entries: SQLInputValue[][] = [];
    try {
      for await (const item of handle) {
        const name = item.name;
        const childPath = directory.relative_path
          ? `${directory.relative_path}/${name}`
          : name;
        const fullPath = resolve(fullDirectoryPath, name);
        if (isExcluded(fullPath)
          || isExcluded(`${fullPath}-wal`)
          || isExcluded(`${fullPath}-shm`)
          || isExcluded(`${fullPath}-journal`)) {
          continue;
        }
        const parentPath = directory.relative_path || null;

        try {
          const info = await lstat(fullPath);
          const common = [
            session.id,
            childPath,
            parentPath,
            name,
            "other",
            "unsupported",
            info.size,
            info.mtime.toISOString(),
            info.mode,
            null,
            null,
            null,
          ];

          if (info.isSymbolicLink()) {
            entries.push([
              session.id, childPath, parentPath, name, "symlink", "ok",
              info.size, info.mtime.toISOString(), info.mode, null,
              await readlink(fullPath), null,
            ]);
          } else if (info.isDirectory()) {
            entries.push([
              session.id, childPath, parentPath, name, "directory", "pending",
              info.size, info.mtime.toISOString(), info.mode, null, null, null,
            ]);
          } else if (info.isFile()) {
            const hash = await sha256File(fullPath);
            const after = await stat(fullPath);
            if (info.size !== after.size || info.mtimeMs !== after.mtimeMs) {
              entries.push([
                session.id, childPath, parentPath, name, "file", "error",
                after.size, after.mtime.toISOString(), after.mode, null, null,
                "File changed while it was being indexed",
              ]);
            } else {
              entries.push([
                session.id, childPath, parentPath, name, "file", "ok",
                after.size, after.mtime.toISOString(), after.mode, hash, null, null,
              ]);
            }
          } else {
            entries.push(common);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          entries.push([
            session.id, childPath, parentPath, name, "other", "error",
            null, null, null, null, null, message,
          ]);
        }

        if (entries.length >= 128) {
          entriesTransaction(entries.splice(0));
        }
      }
      if (entries.length) entriesTransaction(entries);
      finishDirectory.run(session.id, directory.relative_path);
    } catch (error) {
      if (entries.length) entriesTransaction(entries);
      setEntryError(database, session.id, directory.relative_path, error);
    }
  }

  const totals = database.prepare(`
    SELECT COUNT(*) AS entry_count,
           SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS error_count
    FROM filesystem_entries WHERE scan_id = ?
  `).get(session.id) as { entry_count: number; error_count: number | null };
  database.prepare(`
    UPDATE scan_sessions
    SET status = 'completed', completed_at = ?, entry_count = ?, error_count = ?
    WHERE id = ?
  `).run(new Date().toISOString(), totals.entry_count, totals.error_count ?? 0, session.id);

  return {
    scanId: session.id,
    rootPath,
    entryCount: totals.entry_count,
    errorCount: totals.error_count ?? 0,
    resumed,
  };
}

export function validateRelativeDirectory(value: string): string {
  if (isAbsolute(value) || value.split(/[\\/]/).some((part) => part === "..")) {
    throw new Error(`Directory must be a path relative to the scanned root: ${value}`);
  }
  const parts = portablePath(value).split("/").filter((part) => part && part !== ".");
  return parts.join("/");
}
