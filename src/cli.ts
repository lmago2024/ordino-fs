#!/usr/bin/env node
import { homedir } from "node:os";
import { resolve } from "node:path";
import { Command } from "commander";
import pino from "pino";
import { compareDirectories, findDuplicates, listScans } from "./analyzer.js";
import { openDatabase } from "./database.js";
import { scanDirectory } from "./scanner.js";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
const defaultDatabase = resolve(homedir(), ".ordino-fs", "index.sqlite");
const program = new Command();

async function withDatabase<T>(
  databasePath: string | undefined,
  callback: (database: ReturnType<typeof openDatabase>) => T | Promise<T>,
): Promise<T> {
  const database = openDatabase(databasePath ?? defaultDatabase);
  try {
    return await callback(database);
  } finally {
    database.close();
  }
}

program
  .name("ordino")
  .description("Index and analyze filesystem collections without modifying their sources")
  .version("0.1.0");

program.command("scan")
  .description("Index a directory tree and hash regular files")
  .argument("<path>", "source directory to scan")
  .option("-d, --database <path>", "SQLite index path")
  .option("--resume <scan-id>", "resume an interrupted scan of the same root")
  .action(async (sourcePath: string, options: { database?: string; resume?: string }) => {
    await withDatabase(options.database, async (database) => {
      const result = await scanDirectory(
        database,
        sourcePath,
        options.resume,
        [resolve(options.database ?? defaultDatabase)],
      );
      const errors = database.prepare(`
        SELECT relative_path AS path, error FROM filesystem_entries
        WHERE scan_id = ? AND status = 'error' ORDER BY relative_path
      `).all(result.scanId);
      for (const error of errors) logger.warn({ scanId: result.scanId, ...error }, "Entry could not be indexed");
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });
  });

program.command("status")
  .description("List saved scan sessions")
  .option("-d, --database <path>", "SQLite index path")
  .action(async (options: { database?: string }) => {
    await withDatabase(options.database, (database) => {
      process.stdout.write(`${JSON.stringify(listScans(database), null, 2)}\n`);
    });
  });

program.command("duplicates")
  .description("Report exact duplicate files from a completed scan")
  .argument("[scan-id]", "scan to report (defaults to the most recent completed scan)")
  .option("-d, --database <path>", "SQLite index path")
  .action(async (scanId: string | undefined, options: { database?: string }) => {
    await withDatabase(options.database, (database) => {
      process.stdout.write(`${JSON.stringify(findDuplicates(database, scanId), null, 2)}\n`);
    });
  });

program.command("compare")
  .description("Compare unique file contents in two indexed directories")
  .argument("<scan-id>", "completed scan containing both directories")
  .argument("<directory-a>", "directory path relative to the scanned root")
  .argument("<directory-b>", "directory path relative to the scanned root")
  .option("-d, --database <path>", "SQLite index path")
  .action(async (scanId: string, directoryA: string, directoryB: string, options: { database?: string }) => {
    await withDatabase(options.database, (database) => {
      process.stdout.write(`${JSON.stringify(
        compareDirectories(database, scanId, directoryA, directoryB),
        null,
        2,
      )}\n`);
    });
  });

program.parseAsync().catch((error: unknown) => {
  logger.error({ err: error }, "Command failed");
  process.exitCode = 1;
});
