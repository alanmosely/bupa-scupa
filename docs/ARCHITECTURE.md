# Architecture

SCUPA is a small JavaScript application with one shared claims engine. It has no
server, database service, AI integration or runtime package installation.

| Location                                                             | Responsibility                                                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `src/core/model.js`, `src/version.js`                                | Canonical fields, statuses, portal origin, documented data types and version                          |
| `src/core/portal.js`, `portal-pages.js`, `refresh.js`                | Verified sync orchestration, manual session recovery, member navigation and bounded refresh selection |
| `src/core/download.js`, `safety.js`                                  | Download transports, validation, identity checks, retries and immutable PDF revisions                 |
| `src/core/parse.js`, `extract.js`, `statements.js`, `assessments.js` | Archive scanning, Xpdf, layout interpretation and conflict handling                                   |
| `src/core/money.js`, `claims.js`                                     | Integer minor units, attention criteria, filters and grouped totals                                   |
| `src/core/history.js`, `backup.js`                                   | Assessment history, source hashes, archive checks and verified separate-copy restore                  |
| `src/core/merge.js`, `csv.js`, `util.js`                             | Validation, canonical CSV, backups, reports and atomic writes                                         |
| `src/core/service.js`                                                | Household operations, archive snapshots, locks, recovery and exports                                  |
| `src/agent.js`, `agent-schema.js`                                    | Versioned commands, output reservation, JSON responses and progress schemas                           |
| `src/desktop/main.cjs`, `preload.cjs`, `worker.js`                   | Electron lifecycle, validated IPC and cancellable operations                                          |
| `src/ui/`                                                            | Local HTML/CSS interface; DOM and preload types in `dom.d.ts`                                         |
| `scripts/`, `test/`                                                  | Reproducible packaging, privacy checks and synthetic regression tests                                 |

## Data flow and boundaries

Sync authenticates in a fresh manual browser session, verifies member ownership,
archives PDFs, parses them, validates the complete batch, then merges. A failure
before merging preserves the master; downloaded PDFs remain available to retry.
PDFs and changed revisions are permanent. Backups precede master replacement.

`browser.js` launches installed Microsoft Edge through Playwright's `msedge`
channel, then tries `chrome` if Edge cannot start. Browser executables are not
bundled or downloaded. Each launch uses a temporary profile and a new context;
personal browser sessions are never attached. Electron remains the local UI.

After every attachment for a claim downloads successfully, `current.json` records
that claim's current PDF filenames and SHA-256 hashes atomically. Parsing excludes historical files
from that claim, so a restored original can supersede a later archived revision.
Legacy folders without this metadata contribute every candidate. Selection groups
all statements for a reference across folders. A strictly later payment date can
supersede an earlier one. Incompatible candidates tied at the latest date or
without reliable ordering defer that claim. Filesystem timestamps do not rank
assessments. Full refresh revisits every portal claim, bypassing the incremental
date filter; manual login and member verification stay the same.

Parsing returns records with structured errors and human-readable warnings.
Unparsed benefit rows, missing or multiple payment totals, and uncertain currency
defer every claim referenced by the affected document. Recognised Bupa layouts
need no manual approval. New deferred claims become placeholders with blank
amounts; existing assessments are preserved. Other validated claims still merge.
Corrupt archive metadata and conflicting ownership block the entire batch.
The service merges parser results directly; `parsed.json` is a
diagnostic snapshot, not a second input. Reparse updates available statement
metadata while preserving identity, audit notes and values missing from the new
statement. Payment dates follow the selected assessment, including a restored
older assessment, so dates and amounts remain consistent.

`discovery.js` reads labelled profile fields and scoped member links on the first
sync. Unknown or ambiguous metadata stops discovery. The human confirms the
complete household before settings are saved, then confirms each profile before
its first import. Existing archives keep their configured member IDs and names;
discovery does not silently add, remove or reassign existing members. A manual
setup fallback handles unsupported portal layouts.

The local agent passes an immutable archive context to locks, snapshots,
parsing and merging. Backup inspection uses separate contexts for the source
and copy. Desktop commands still run in a fresh worker with an archive-scoped
default for interactive operations. Never switch worker defaults mid-operation.
The renderer cannot choose arbitrary executable paths or access Node APIs.

During a parse, the extraction cache keys on PDF SHA-256, reader and parser
version. The text cache is bounded and discarded after the run. Each member's
parsed records are separate. Every file still goes through classification and
review checks. A recheck always reads the PDFs again.

Assessment history shares the master replacement journal. The journal can
replay history and a pending report using the same batch identifier without
duplicating the change. Follow-up activity is saved with the workspace.
Historical links require a recorded source, member boundary checks, a matching
hash, a valid PDF and a fresh check for the reference in the statement.
Backup and restore destinations come from native dialogs in the main process.
The copy routine walks actual entries, rejects links and verifies the destination
inventory separately. Manifest filenames never choose a copy destination.

The portable EXE is built through electron-builder's supported `nsis.script`
option using `scripts/portable.nsi`. Its native temporary-file reservation remains
present while a private sibling directory holds the extracted application and
until cleanup succeeds. A pre-existing directory is never adopted or removed.
The script uses native file extraction and command execution without NSIS plugins,
installer actions, registry writes or elevation. Do not restore the stock portable
target: even `unpackDirName: true` reproduced a race in NSIS's plugin-directory
allocation, letting simultaneous launches overwrite or remove the same runtime.
Archive locks still protect concurrent writers independently of launcher isolation.

Member IDs are permanent. Name corrections update display names and back up the
household settings; existing references must still pass ownership checks, and
the human must reconfirm the corrected member. This is not a member transfer API.

Writers acquire an exclusive `.scupa-lock`. Recovery acquires `.scupa-recovery`;
writers check that guard before and after lock acquisition. Recovery removes a
lock only if its PID is confirmed absent. Permission errors, malformed locks and
PID reuse fail closed. New recovery guards can be retried after their owner stops;
legacy ownerless or unreadable guards still require manual recovery.

Agent output/event files are reserved before mutation and must be outside the
archive. Responses may contain health data; progress events contain control state
only. A member-scoped claims query also scopes the returned member dictionary.
Agents cannot supply passwords or bypass human member confirmation.

## Making changes

Keep business rules in the core and use the service boundary from both entry
points. Change schemas and contract tests together. Add a synthetic regression
for ownership, amount parsing or file-write changes; never copy a real statement.
Run `npm test` and `npm run check`. Browser changes also need `npm run test:portal`;
UI changes need `npm run test:desktop`. Packaging changes need packaged and full
portable smoke tests plus `npm run release:check`.

JavaScript is checked with TypeScript `checkJs`, including null checks. JSDoc
records meaningful boundaries; this is incremental typing, not a fully strict
TypeScript conversion. ESLint catches common mistakes and Prettier maintains a
consistent format. Prefer readable functions over clever general frameworks.
