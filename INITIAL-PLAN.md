# Ordinō FS (`ordino-fs`)

> **Rediscover the past. Reconstruct the present. Preserve the originals.**

**Status:** Initial planning document
**Project:** Ordinō FS
**Repository:** `ordino-fs`
**CLI:** `ordino`
**Proposed internal engine name:** TreeSmith(became Ordina-Fs) (reconstruction/planning engine)

## 1. Vision

Ordinō FS is a local-first filesystem archaeology, indexing, deduplication, and AI-assisted reconstruction application. It helps recover an organized collection from years of overlapping notebook backups, copied directories, photographs, personal and work documents, and legacy software. It identifies exact duplicates, probable versions, and relationships among historical directory trees, then proposes a new directory structure for review.

**Core promise:** Keep `INPUT/` untouched. Build a reviewed, traceable structure in `OUTPUT/` without blindly deleting unique or historically meaningful content.

## 2. Goals and non-goals

### Goals
- Index all accessible files and directories, including metadata, SHA-256 hashes, names, sizes, timestamps, and relationships.
- Find exact duplicate content, near-duplicate photos, similar filenames, overlapping directories, and likely backup generations.
- Report explainable similarity scores and differences for files and directories.
- Preserve provenance: every proposed output item maps to one or more original paths.
- Let users review, adjust, save, and compare virtual organization plans before execution.
- Use optional AI to propose classification and organization, not to directly modify files.
- Produce a new `OUTPUT/` tree, using hard links where safe and possible or independent copies when required.
- Support Linux first, with cross-platform design for Windows.

### Non-goals for the MVP
- Automatic deletion of source files.
- Unreviewed AI filesystem changes.
- Treating newest modification timestamp as proof of best version.
- Running old software or guaranteeing compatibility of archived installers.
- Sending private file contents to cloud AI by default.

## 3. Safety invariants

1. **No source mutation:** Never rename, delete, truncate, overwrite, or move files under `INPUT/`.
2. **Hard-link warning:** Hard links share file contents with the source. Editing either linked path changes the same underlying data. Hard links are **not** independent backups and cannot guarantee source immutability against external applications.
3. **Filesystem check:** Hard links require compatible support and source/destination on the same filesystem. Detect this before planning or execution; offer copy mode otherwise.
4. **Protected output:** Treat hard-linked `OUTPUT/` as read-only, make the risks conspicuous, and recommend independent copies for any editable destination. Permissions alone are not a complete safeguard.
5. **No accidental rescans:** Exclude `OUTPUT/`, database files, caches, and application working directories from `INPUT/` traversal, even if nested.
6. **No automatic loss:** Exact content duplicates may share one chosen output representation, but differing hashes are never silently discarded as mere duplicates.
7. **Explicit approval:** Validate a saved plan, show a dry-run, and require deliberate user approval before execution.
8. **Auditable and restartable:** Record decisions and operations; support interrupted scan and execution recovery.
9. **Path safety:** Reject traversal, escaping paths, destination collisions, and unsupported file types or link targets. Define a safe symlink policy before execution.
10. **Verification:** Validate source identities and hashes before use; verify outputs and record discrepancies. Warn if source files change after indexing.

## 4. Platform and filesystem strategy

**Initial development target: Linux**, where the collection currently resides. Design filesystem access behind an adapter to permit later Windows support. Record filesystem identity, case sensitivity, path normalization, timestamps available on each platform, file IDs/inodes, permissions, and symlink behavior. Do not assume original Windows creation timestamps survived copying to Linux.

Hard links are suitable for a space-efficient, **non-editable view** of the same content. For a truly independent, editable reorganized collection, use copy mode. Consider reflinks later when supported, but never assume availability.

## 5. Proposed architecture

```text
apps/
  api/           Fastify REST API
  cli/           Commander CLI
  web/           React + Vite UI
packages/
  core/          Shared domain models and interfaces
  database/      SQLite access and migrations
  scanner/       Traversal, metadata, hashing, checkpoints
  analyzer/      Duplicate groups and similarity scoring
  planner/       Virtual destination tree and plan validation
  executor/      Dry-run, hard-link/copy execution, verification
  ai/            Provider-neutral AI planning adapter
  shared/        Schemas, configuration, utilities

docs/            Architecture, decisions, specifications
 tests/           Fixtures and integration tests
```

Suggested stack: **Node.js, TypeScript, SQLite, Fastify, React, Vite, Commander, Zod, Pino, Vitest**. Evaluate `better-sqlite3` for SQLite access. Keep long-running scanning jobs independent from HTTP request lifetimes; API and CLI should invoke the same domain services.

### Processing pipeline

```text
INPUT -> Scanner -> SQLite Index -> Analyzer -> Review UI
                                           |
                                  AI Context Builder (optional)
                                           |
                                  Structured AI Proposal
                                           |
                                Virtual Organization Plan
                                           |
                               Validation + Human Approval
                                           |
                                Dry-run -> Executor -> OUTPUT
                                           |
                                  Verification + Audit Log
```

## 6. Indexing and metadata

### Files
- Source path, normalized name, extension, parent directory, depth.
- File size, SHA-256, timestamps with provenance and precision, permissions.
- File type based on extension and signature, MIME where possible.
- Filesystem identity and file ID; symlink identity/target without blindly following links.
- Name tokens and content classification: photo, document, video, audio, archive, software, unknown.
- Optional later: image dimensions, EXIF/capture date, perceptual hash, document keywords, extracted text.

### Directories
- Path, name, parent, depth, child counts, apparent total size.
- Unique-content size, direct and recursive content signatures, structure fingerprint.
- Source/scan identifiers and historical relationship candidates.

### Scanner behavior
- Stream traversal and hashing; bounded concurrency and memory use.
- Checkpoint progress and resume interrupted scans.
- Support incremental scans with change detection and optional rehash verification.
- Log unreadable files, permission failures, loops, and unsupported types without terminating the whole scan.
- Detect existing hard links to avoid double-counting physical content.
- Exclude configured paths and avoid following symlinks by default.

## 7. SQLite domain model (initial proposal)

| Table | Purpose |
|---|---|
| `schema_migrations` | Database schema versioning |
| `scan_sessions` | Scan roots, options, progress, results |
| `filesystem_entries` | File/directory locations and parent links |
| `content_objects` | Unique content keyed by verified SHA-256 and size |
| `file_hashes` | Hash algorithms and computation state |
| `file_metadata` | Typed extracted metadata |
| `directory_fingerprints` | Structure and content signatures |
| `duplicate_groups` | Exact-content matches |
| `similarity_matches` | Candidate comparisons, scores, evidence |
| `content_groups` | Related but nonidentical versions/variants |
| `user_decisions` | Approvals, rejections, preferred copies, locks |
| `organization_plans` | Named, versioned virtual output plans |
| `plan_operations` | Proposed destination and source references |
| `execution_logs` | Per-operation outcomes and verification |
| `ai_sessions` | Provider, prompt/context version, proposals |

**Important distinction:** A filesystem *location* is not a unique *content object*. Multiple historical paths may refer to identical bytes. Keep both identities and all provenance.

## 8. Analysis and scoring

### File matching
1. **Exact duplicate:** same verified size and SHA-256; 100% content identity.
2. **Candidate related file:** similar normalized names, sizes, dates, locations, and types; **not** proof of identical content.
3. **Photo similarity (later):** perceptual hashes, dimensions, capture metadata, and side-by-side review.
4. **Document revisions (later):** distinguish byte-identical copies from content revisions.

### Directory comparison
Report separate, explainable metrics rather than one opaque score:
- Exact-content overlap, with denominator clearly defined.
- Containment: percentage of A's unique content also found in B, and vice versa.
- Filename similarity and same-name/different-content conflicts.
- Structural similarity and likely subset/superset relationship.
- Confidence/evidence for a possible historical backup relationship.

Example: an older directory fully contained in a newer one is a **subset**, not necessarily an inferior duplicate. A merged proposal should retain the union of distinct content and flag conflicts.

### Preferred-copy policy
Do not automatically equate newest timestamp with best copy. Prefer original-quality photos when supported by evidence; preserve meaningful edits and document revisions; keep related legacy software bundles together. Route uncertain cases to review.

## 9. UI concepts

1. **Dashboard:** scan progress, totals, content types, exact duplicate counts, estimated savings, errors.
2. **Directory Explorer:** dual trees, ranked related directories, subset/superset indicators, detailed diff.
3. **Duplicate Explorer:** content groups, all original paths, chosen representative, provenance.
4. **Photo Explorer:** thumbnails, visually similar clusters, metadata, side-by-side comparison.
5. **Organization Planner:** fully virtual `OUTPUT/` tree; move/rename/group items, compare plans, lock decisions.
6. **Review Queue:** ambiguous versions, conflicts, uncertain classifications, missing metadata.
7. **Scan History:** previous runs, errors, changes, resume status.

Every displayed similarity percentage should open an explanation of its formula and evidence. Allow filters by source root, date, type, size, similarity, and review status.

## 10. AI contract

AI is **optional** and **advisory**. A provider-neutral adapter consumes bounded, privacy-conscious summaries from SQLite: directory hierarchy, names, types, hashes/group identifiers, relationships, keywords, timestamps, and user preferences. Do not upload actual file contents by default.

AI returns schema-validated JSON describing proposed directories, file-to-destination mappings, chosen representatives, confidence, rationale, and review flags. The local validator rejects unknown source IDs, invalid paths, collisions, unsupported operations, and unapproved omissions. AI has **no direct filesystem write access**.

Remember user choices as reusable preferences, but keep them inspectable and reversible.

## 11. Reconstruction workflow

1. Select indexed source roots and create a named plan.
2. Generate a virtual destination tree using rules, manual edits, and optionally AI.
3. Review duplicates, revisions, directory merges, and uncertain items.
4. Validate coverage, source identities, destination paths, link feasibility, and collisions.
5. Produce a dry-run: planned paths, unique content, links/copies, space estimate, exceptions.
6. Approve a specific immutable plan version.
7. Execute idempotently with a journal, using hard links only when explicitly selected and safe; otherwise copy.
8. Verify results and retain source-to-output provenance and execution logs.

**Output policy:** Never overwrite existing output paths silently. Prefer a new, uniquely named output generation and a manifest describing its exact contents. For hard-link mode, make the shared-content caveat unavoidable.

## 12. CLI outline

```text
ordino scan <path>             # Index a source tree
ordino status                  # Scan/index summary
ordino duplicates              # Exact duplicate report
ordino compare <dirA> <dirB>   # Directory relationship report
ordino plan create             # Create virtual organization plan
ordino plan validate <id>      # Validate saved plan
ordino plan dry-run <id>       # Preview filesystem actions
ordino execute <id>            # Execute approved plan
```

Exact flags, API endpoints, and command naming should be specified before implementation. Support machine-readable JSON output for automation.

## 13. Phased implementation roadmap

| Phase | Deliverable | Exit criterion |
|---|---|---|
| 1. Foundation | Monorepo, config, migrations, API, CLI, UI shell, tests | Apps start and share validated types |
| 2. Indexer | Safe scanner, metadata, SHA-256, progress, resume | Test fixture indexes reproducibly without changes |
| 3. Analyzer | Exact duplicates, directory overlap, explainable reports | Known duplicate/overlap fixtures produce expected results |
| 4. Review UI | Dashboard, directory comparison, duplicate explorer | User can inspect and record decisions |
| 5. Planner | Virtual tree, plan versions, validator, dry-run | Every proposed output path is traceable and conflict-free |
| 6. Executor | Safe hard-link/copy modes, journal, verification | Approved plan reconstructs fixture and verifies contents |
| 7. AI | Provider adapter, bounded context, structured proposals | AI suggestions are reviewable and cannot bypass validation |
| 8. Advanced | Photo similarity, document extraction, historical timeline | Features tested against curated fixtures |

**Smallest useful MVP:** Scan a chosen input root, persist file/directory metadata and SHA-256, display exact duplicate groups, and compare two directories using content overlap. No AI or output writing is necessary to prove the core model.

## 14. Open design decisions

- How should scan roots and external `INPUT/` / `OUTPUT/` paths be configured?
- Should the first release support hard-link execution at all, or copy mode first for maximum safety?
- How should symlinks, mount points, special files, and filesystem errors be represented?
- What is the default similarity formula, and how should weighted scores be calibrated?
- What retention policy applies to different document revisions and photo edits?
- What local AI provider interface and privacy controls should be supported?
- How should case-insensitive filename collisions be handled for Windows output?
- How should very large scans manage database growth and content extraction costs?

## 15. Initial VS Code implementation brief

> You are starting **Ordinō FS**, a local-first TypeScript application for indexing and reconstructing overlapping historical filesystem collections. Read this document as the initial product and architectural specification. First review the safety invariants and open decisions. Propose a monorepo structure, SQLite schema, package interfaces, and an MVP implementation sequence. Document architecture decisions before writing major features. Then scaffold the foundation and implement the smallest useful MVP: non-destructive scanning, metadata and SHA-256 persistence, exact duplicate reports, and explainable directory overlap. Use Node.js, TypeScript, SQLite, Fastify, React/Vite, Commander, Zod, Pino, and Vitest. Build reusable domain services shared by the API and CLI. Include migrations, fixture-based tests, resumable scan design, and robust error reporting. Do not implement automatic deletion, unreviewed AI execution, or filesystem writes to the source. Treat AI integration and reconstruction execution as later phases with explicit validation and approval gates.

---

*This is an initial working plan, intended to evolve through architecture review and implementation.*
