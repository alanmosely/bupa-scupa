# BUPA SCUPA 0.4.1

## Payment accuracy

- SCUPA flags ambiguous benefit amounts and damaged treatment rows for review.
  Previously recorded payments stay in place. New claims awaiting review have
  unknown amounts. Other verified claims can still import.
- An undated reassessment clears the old payment date from the current claim.
  The timeline retains the previous date.
- **Total paid** includes negative corrections in its claim list. CSV exports
  keep negative amounts numeric and protect text fields from spreadsheet formulas.

## Documents and recovery

- Opening a current PDF now checks the recorded SHA-256 when available.
  An altered document cannot hide other valid documents in the same claim.
  Older files without an original hash still have limited verification.
- Backup stops if the capitalisation of a managed name could make the inventory
  incomplete. The [recovery guide](ARCHIVE.md#recover-an-earlier-master)
  explains why the CSV, history and pending journal belong together.

## Filtering and sync

- Selecting a received month now keeps existing date filters. Saved views and
  CSV exports preserve the intersection. **Clear received month** removes
  that constraint alone.
- A recognised MembersWorld maintenance notice ends sync with a message to
  try later. The agent API reports `BUPA_MAINTENANCE`. Login, MFA and first
  import confirmations remain manual.

## Upgrade

Back up the complete archive and close SCUPA before replacing the application.
Choose **Archive options → Recheck saved PDFs** to apply the import fixes
offline, then inspect **Archive help**. A recheck cannot recover missing
documents or infer an unknown amount. Keep your pre-upgrade backup if you
may return to 0.4.0, which cannot read views saved with the new month filter.

The Windows x64 preview is unsigned. It requires Windows 10 or 11 and uses
installed Edge or Chrome for sync. A fresh Windows installation and live
household sync remain unverified. See [validation](VALIDATION.md).

The package includes Electron's shared FFmpeg library under LGPL-2.1-or-later.
The matching source, patches, build materials and licence are in
`resources/ffmpeg`. Xpdf's GPL v3 source and notices are in `resources/xpdf`.
