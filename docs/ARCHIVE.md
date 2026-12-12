# Archive, backups and recovery

SCUPA keeps its archive separately from the application. The default is
`Documents/BUPA SCUPA`; choose another private folder before your first sync if
needed. Replacing the executable does not move or remove the archive.

## Files

| Path                             | Contents                                                       |
| -------------------------------- | -------------------------------------------------------------- |
| `household.json`                 | Private member names and settings                              |
| `workspace.json`                 | Personal follow-up notes, dates, pins and saved views          |
| `raw/`                           | Permanent PDF archive, including changed revisions             |
| `master/claims.csv`              | Canonical claim records                                        |
| `master/history.json`            | Assessment history, source filenames, hashes and changes       |
| `last-backup.json`               | Time and checksum of the last backup created and verified here |
| `raw/<member>/last-checked.json` | Portal checks used for refresh scheduling                      |
| `master/backups/`                | Previous master versions                                       |
| `parsed.json`                    | Parsing results and diagnostics                                |
| `reports/`                       | Changes from each merge                                        |
| `household-backups/`             | Previous settings after name corrections                       |

Back up the **entire archive folder**. These files contain personal records and
must stay out of public repositories and issue reports. SCUPA does not encrypt
them; use your operating system's account controls, disk encryption and backups.
See [privacy](../PRIVACY.md).

Keep the files and folders inside the archive together. SCUPA refuses links
and junctions that redirect its master, backups or PDF folders. A redirected
reports folder leaves the change report pending. The archive root itself can
still be selected through a folder alias.

SCUPA checks master claim references and household membership before displaying,
exporting or syncing claims. If it reports a duplicate reference, unknown member
or damaged CSV, preserve the archive and check the master and household backups
from the same household before retrying.

Each successfully downloaded claim has a `current.json` file beside its PDFs.
It identifies the complete set returned by the portal, including a restored older
revision. Parsing uses those files; previous PDFs remain as history. A failed or
cancelled claim download leaves its previous selection intact. For a new claim,
PDFs saved during an interrupted download stay out of the assessment until the
complete attachment list has been downloaded and checked.

After a failed or cancelled sync, click **Sync with Bupa** again to resume.
Sign in and confirm members as usual. SCUPA rechecks the portal's attachment lists
and reuses validated PDFs saved during the interrupted sync, including documents
completed before another PDF in the same claim failed. Each claim's private
`download-progress.json` stores attachment identifiers as hashes, PDF hashes,
sizes and completion times; no authenticated URLs or login data are saved.
The progress message says when a saved PDF is reused.

If SCUPA recognises the MembersWorld maintenance notice, sync stops and keeps
your saved claims and downloaded PDFs. Wait until MembersWorld is back online
before starting another sync. Signing in again will not clear an outage.

If Bupa signs you out during a download, sign in again in the same browser.
SCUPA rechecks the member and remaining claims, then fetches fresh document
links. If a claim disappears, its received date changes or its document list
changes, sync stops. Start sync again to check the new list. Previously saved
PDFs stay in the archive.

Resume is limited to 24 hours and downloads saved after the last successful sync.
Matching files must still pass PDF, size and SHA-256 checks. New or changed
attachment identifiers, missing files and damaged files download again. Recent
completed claims from older versions can also resume when their entire
`current.json` filename set matches the fresh attachment list. Loose PDFs from an
incomplete older download are downloaded again. **Refresh all claims** always
downloads every selected PDF. A download checkpoint never approves an assessment;
the usual document reviews and parsing checks still apply.

SCUPA sends an assessment to review if a benefit row has a damaged date or
the extracted figures cannot distinguish the amount claimed from the amount
paid. A replacement assessment without a payment date leaves that date blank.
The previous date remains in the change history.

For legacy folders without a current selection, SCUPA considers all available
statement revisions. If two current assessments disagree and the payment dates
cannot establish which is later, SCUPA flags the affected claim for review.
Copying, renaming or restoring files cannot resolve a conflict. The last known
payment stays in the master. New claims show unknown amounts. Check the original
documents in **Archive help** and refresh to get the current selection. If Bupa
continues to provide conflicting documents, the claim stays under review.

Use **Archive options → Refresh all claims** to record the
current files for every claim still available in Bupa's 36-month window. This
also catches reassessments outside the normal 14-day incremental overlap.
Normal sync always checks claims missing from the verified member's archive,
even when their references are older than the overlap. It also revisits claims
awaiting statements or a document review. After verification a normal sync
also checks up to five older pinned, scheduled or unreviewed partial/rejected
claims per member after a day and up to three other older claims after 30 days.
Never-checked claims and then the least recently checked come first in each
group. These checks run only when you start a sync. A check date means SCUPA
visited the claim, even when a new statement was still pending.
**Recheck saved PDFs** works offline
and does not fetch portal changes.

After a successful sync or recheck, expand **View changes** to see added claims
and the previous and new values for updated claims. Claimed and paid amounts use
their own currencies. The summary covers the latest run in this window and clears
when another run starts or you change archives. Change reports are also saved in
`reports/`.

If the change report cannot be saved after the CSV is updated, SCUPA shows a
pending-report message and retains the report details beside the master CSV.
Restore write access to `reports/` and choose **Recheck saved PDFs** to save the
report without reimporting those claims. Keep the pending report file with the
archive backup until the retry succeeds.

Changes to Bupa's assessment reasons count as updates even when the payment and
status stay the same. Dated assessment-note entries retain the new reason and the
previous audit history. Rechecking unchanged PDFs does not add repeat entries.

A statement can assess several claims. Claim details includes related statements
saved under another claim for the same member. Links must still match the current
PDF selection, SHA-256 and claim references extracted from the PDF. Recheck saved
PDFs once to build these links for an archive parsed by an older version.

In the master CSV, `currency` describes `claimed` and `paid_currency` describes
`paid`; `invoice` holds the provider invoice number. Earlier CSVs without invoice
numbers or with one currency remain readable. Their header is
upgraded on the next successful merge, with the original CSV backed up first;
queries and dry runs do not rewrite it. Older previews cannot read the new header.
Invoice numbers missing from an older CSV are populated when its saved assessments
are successfully rechecked or synced.

## Browsing and following up

The dashboard shows household totals. Select a total to replace the active
filters. **Total paid** includes negative corrections. Selecting it shows
nonzero payments of either sign. The CSV keeps signed amounts numeric.
**Claim breakdown** groups the current results by member, month received
or provider. Selecting a month narrows the current results and keeps the
original date range, including treatment or payment dates. Use **Clear received
month** to remove only that constraint. Saved views and CSV exports use both
filters. **Possible shortfall** includes
positive differences on partially paid or rejected claims with comparable
currencies and no pending import. Check your invoice before treating any
difference as an outstanding balance. Exports include all matching rows even
when only the first 100 are visible.

**Recent changes** keeps unseen changes and the latest 150 additions and
reassessments. Marking these as seen is separate from reviewing an assessment.
**Claim timeline** includes recorded changes and follow-up actions. Times are
when SCUPA recorded them. For existing archives use **Recheck saved PDFs** to
establish a source for unchanged assessments. Earlier events cannot be
reconstructed reliably. A historical statement opens only when its saved hash
and extracted claim reference still match. It stays separate from the current
document selection.

Select a claim row or its reference to open claim details. This shows assessment
dates, invoice number, payment recipient, benefit category and archive notes. The
document buttons open the current statements and supporting PDFs in your usual
PDF viewer. If a current file differs from its recorded SHA-256, SCUPA blocks
that file and shows a warning. Other verified documents remain available.
Older PDFs without a recorded hash cannot be checked against their original
download. Opening a PDF leaves its classification unchanged. Review documents
in Archive help. Historical revisions remain in
the archive.

**Needs attention** shows awaiting statements with their age, rejected and partially
paid assessments to review, and personal pins or follow-up dates. A payment
difference alone does not establish a balance owed: check the statement and invoice.
Expand **Your follow-up** in claim details to add notes, a last-chased date and a
next follow-up date, then choose
**Save follow-up**. Scheduled follow-ups appear immediately and show whether due.
The collapsed section shows a brief summary of your saved follow-up.
If another window saves changes to the same follow-up, your draft stays open.
Copy your edits, reopen the claim and combine them with the latest notes before saving.
No notification is sent; open the queue to check them.

**Reviewed — no further action on this assessment** clears its automatic attention
reason. Pins and scheduled follow-ups still keep it in the queue; clear those fields
when finished. Changed assessment values or audit notes invalidate the review, so
the updated assessment can return to the queue. Reopen claim details before reviewing
an assessment that changed while its drawer was open. Personal notes never change Bupa's
status, payment amounts, archive audit notes or exported assessment CSV.

Search, member and status are always visible. Open **More filters** for provider
and a date range. Choose which date the range uses; records without that date are
excluded when a range is set. Sort
with the column headings or the sort controls. Amounts sort within each currency.
**Export shown claims** uses exactly the current filters and sort order, including
filters hidden when More filters is collapsed. Their summary remains visible above
the results. In **Views**, **Save current view** stores the current view, filters,
dates and sorting in this archive. Select it from Saved views to reuse it, or choose
**Remove selected view** to delete that saved filter.
Filters for a provider or member no longer present remain selected and return no
matches, rather than silently broadening the results. Clear them to show all claims.
Follow-up records and views persist across app restarts and are included when you
back up the entire archive.

## Household names

Use **Archive options → Edit household names** to correct spelling while keeping
the same people and claim ownership. Corrections require confirmation at the
next sync. Use a separate archive for a different household; do not rename one
person as another.

## Download errors

If a document response fails PDF validation, SCUPA retries it through the logged-in
Bupa browser. Both methods must return a complete PDF before it can enter the
archive. If neither succeeds, the existing PDFs and current-file selections stay
intact and the merge stops.

`reports/download-errors.jsonl` records rejected response metadata: HTTP status,
content type, byte count, detected format, PDF markers and private claim context.
It does not contain downloaded bodies, authentication data or request URLs. Keep
this report private with the rest of the archive.

## Parsing errors

Open **Archive help** to see affected files. Keep these diagnostics private.
Recognised Bupa statements import automatically, including reassessments. SCUPA
checks the Bupa layout and issuer details, benefit rows, payment totals and
currencies. Routine statements do not need a confirmation click.

Impossible payment or treatment dates, missing amount markers such as N/A and
conversion tables with missing or repeated currency labels require review.
SCUPA keeps previous payments for
affected claims while other validated statements can still import.

Where Bupa labels an amount as before tax/discount, the claim amount uses the
final invoice column. The original figure is retained in the assessment notes.
A provider discount is not an unpaid balance. Unlabelled columns and actual
benefit reductions still require the usual checks; payment totals remain authoritative.
Statements with several distinct invoice blocks retain every invoice number and
combine their validated payments only when their currencies and recipients agree.
Already-assessed duplicate invoices stay in the notes rather than creating a new
shortfall alongside a separately paid invoice. Conflicting identities or repeated
totals within one invoice still require review.

Readable booking confirmations, order confirmations and itemised till receipts
are recognised as supporting evidence when they contain no assessment markers.
They cannot establish a Bupa payment. Image-only receipts still need the
content-specific supporting review described below, even beside a readable assessment.

Only affected claims are held back when a document is unfamiliar, unreadable or
has ambiguous amounts. Other claims appear normally. New affected claims appear
with blank amounts and **Statement needs attention**; previous payment values stay
intact for existing claims. Both appear in **Needs attention**, and Archive help
lists the affected documents. Never interpret a blank amount as zero. Corrupt
archive metadata and conflicting claim ownership still block the entire merge.

For an unfamiliar but readable assessment, **Archive help → View PDF** lets you
check every page and **Confirm Bupa assessment** if Bupa issued it and the claims
and totals are correct. Then **Recheck saved PDFs**. This exceptional confirmation
is tied to the exact PDF bytes and filename. A provider invoice or receipt cannot
establish Bupa's payment, and manual confirmation cannot override malformed totals.

Some provider receipts arrive with Bupa's statement tag but contain only images.
For these, **Archive help → View PDF** opens the original in your PDF viewer.
Read every page. If it is an invoice or receipt, choose **Mark as supporting
document** and confirm, then close Archive help and **Recheck saved PDFs**.
Do not use this for Bupa statements; image-only assessments still require review
outside SCUPA and cannot supply payment amounts to the parser.

Both assessment confirmations and supporting decisions are saved beside the PDF
in `document-reviews.json`, tied to that
claim, filename and SHA-256 content hash. The PDF is never renamed or changed.
An image-only supporting review follows a byte-identical copy within the same
claim if Bupa changes its attachment filename. Different bytes require a fresh
review. **Undo supporting classification** removes the review for those bytes;
the next parse will flag the affected claim again.
**Undo assessment confirmation** similarly defers an unfamiliar assessment,
without removing historical master records. Recognised Bupa statements continue
to import automatically. Agents cannot make manual document-review decisions.
These decisions are included when you back up the entire archive. Text extraction
failures and malformed text statements cannot be bypassed with this action.

## Verify and restore a complete backup

1. Choose **Archive options → Check archive integrity**. This checks the master,
   workspace, history, member folders, document selections, PDF structure and
   recorded checksums. A legacy PDF without a recorded hash cannot be compared
   with its original download. An integrity check cannot confirm Bupa's assessment.
2. Choose **Create verified backup** and select a private location outside
   the archive. SCUPA creates a new dated folder, copies its managed files,
   and compares SHA-256 hashes of the source and copy. The managed files are
   the household, workspace, parsed diagnostics and the complete raw, master,
   reports and household-backups trees. Unrelated files at the archive root,
   temporary locks and the local backup receipt are excluded.
3. Keep the whole folder, including `archive/` and `verification.json`. Both
   contain sensitive information. Choose **Verify a backup** to check the copy
   again. A checksum detects changes relative to the manifest. Only use trusted
   backups since someone with write access could replace both.
4. Choose **Restore a backup** in the footer, including before setup. Select
   the backup folder, check the date and counts, then choose a destination.
   SCUPA checks the manifest again and verifies a separate copy before naming
   it `archive`. The original archive stays selected. Use **Choose another
   archive** to open the restored folder. Never work directly in the backup.

If a managed file or folder has different capitalisation, such as `Raw` in
place of `raw`, SCUPA stops the backup and reports the expected name. Keep
a private copy of the entire folder before correcting its name. If both names
exist, never overwrite or combine them. Resolve the conflicting copies first.

If verification fails, preserve both copies and inspect the reported problem.
An interrupted operation may leave an incomplete private folder. A missing
receipt means SCUPA cannot confirm a previous backup from this location.

## Recover an earlier master

The CSV files in `master/backups/` are for comparison. Replacing just
`master/claims.csv` can leave newer entries in `master/history.json` or an
incompatible `master/claims.csv.pending-report.json` journal.

1. Close SCUPA and preserve the **entire current archive** in a private location,
   including the PDFs, history, workspace and any pending report.
2. Follow [Verify and restore a complete backup](#verify-and-restore-a-complete-backup)
   to restore a consistent snapshot into a separate folder.
3. Open the restored folder and check its integrity, claim totals and timelines
   before using it. Retain the original for any changes since the backup.

If you only have a CSV backup, keep it for comparison and leave the original
archive intact. A CSV alone cannot reconstruct the history or the documents.

## Recover an interrupted run

Close other SCUPA windows, then open **Archive help → Recover interrupted run**.
Recovery is offered only when the lock owner is confirmed to have stopped.
Normal errors and cancellation release locks automatically.

If recovery itself was interrupted, the same action can release a guard whose
owner is confirmed to have stopped. Agent writes also retry a verified stale
recovery guard automatically. An unreadable lock or a recovery guard left by
an older version without owner information requires manual recovery.
Close all SCUPA and associated browser processes, restarting Windows if uncertain.
Then remove only `.scupa-lock` and `.scupa-recovery` from the archive and retry.
Do not remove the PDFs or master.
