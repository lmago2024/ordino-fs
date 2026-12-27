# Ordinō FS

Ordinō FS is a local-first filesystem archaeology tool. The current MVP indexes a directory tree, records metadata and SHA-256 hashes in a local SQLite database, reports exact duplicates, and compares the unique content in two indexed directories. Scanning is read-only: it does not rename, move, delete, or write files in the source tree.

## Requirements

- Node.js 22.13 or newer (the built-in `node:sqlite` module is used)
- npm

## Getting started

```powershell
npm install
npm run build
npm test
npm run dev -- scan C:\path\to\collection
```

The database defaults to `~/.ordino-fs/index.sqlite`, outside the scanned tree. Specify another location with `--database`. If it is within the source tree, the database and its SQLite WAL/SHM sidecars are excluded from indexing.

```text
ordino scan <path> [--database <path>] [--resume <scan-id>]
ordino status [--database <path>]
ordino duplicates [scan-id] [--database <path>]
ordino compare <scan-id> <directory-a> <directory-b> [--database <path>]
```

Use `npm run dev -- <command>` during development or `npm run build` followed by `npm start -- <command>`. Commands print JSON to standard output; scan-entry errors are also logged to standard error. A scan can be resumed with its session ID if the process was interrupted before completion. Symlinks are recorded but never followed. Special files are noted as unsupported. Directory paths for `compare` are relative to the scanned root; `.` denotes the root.

The overlap report counts each distinct, successfully hashed SHA-256 once. Containment is the shared unique-content count divided by each directory's unique-content count. Jaccard is shared content divided by the union. Same-name/different-content results flag filenames present with differing hashes in both trees; they are evidence for review, not duplicate decisions.

## Current scope

The initial implementation deliberately focuses on the scanner/analyzer MVP. API, web UI, AI suggestions, plan editing, and output reconstruction are not implemented. Future execution must remain behind an explicit validation and approval step; hard-link output is not an independent backup.
