# Architecture decisions

## 0001: Start with a cross-platform local CLI

The source collection and destination OS are not available in this development environment yet. Begin with a CLI and filesystem APIs from Node.js rather than assuming Linux paths or an `INPUT/` directory. Every scan requires an explicit source path. Keep the database outside that path by default, and exclude the configured database and SQLite sidecars if a user places it inside the scanned tree.

## 0002: Use Node's built-in SQLite for the first index

Use `node:sqlite` and a small versioned schema rather than introducing a native addon dependency before target-platform testing. Node.js 22.13+ is the minimum runtime. Keep database access behind `openDatabase` so a different SQLite adapter can be adopted if target-platform validation requires it.

## 0003: Store locations separately from content identity

Each scan session stores every filesystem location, while regular-file content is identified with a streamed SHA-256. Identical bytes at distinct paths remain separate entries and are grouped only in reports. This preserves provenance and avoids conflating directory location with content.

## 0004: Make the initial scanner read-only and resumable

Do not follow symlinks or mutate source files. Persist directory work as pending/completed entries so a session left running by interruption can continue with `scan <same-root> --resume <scan-id>`. Record unreadable and changing files as errors rather than treating them as successfully indexed.

## 0005: Keep analysis explainable

Directory comparison reports distinct verified-content counts, shared hashes, directional containment, Jaccard overlap, and same-name/different-hash filenames. No opaque combined score or automatic preferred-copy choice is made.

## Deferred until target data/platform is available

- Validate filesystem identity, permissions, timestamp behavior, symlink policy, large-scan throughput, and resumability on the actual Linux collection.
- Decide on a migration strategy if Windows support requires a non-built-in SQLite driver.
- Add API, UI, richer similarity analysis, plan validation, and output generation only after the MVP has been exercised against representative fixtures and real scan metadata.
