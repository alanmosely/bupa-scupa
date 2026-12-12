# BUPA SCUPA 0.4.1

[Portable EXE](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.1/bupa-scupa-x64.exe) ·
[Application ZIP](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.1/bupa-scupa-0.4.1-x64.zip) ·
[Source ZIP](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.1/bupa-scupa-0.4.1-source.zip) ·
[SHA-256 checksums](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.1/SHA256SUMS.txt)

## Payment accuracy

- SCUPA flags ambiguous benefit amounts and damaged treatment rows for review.
  Previously recorded payments stay in place. Check flagged amounts against
  the original statements, even after a recheck. New claims awaiting review
  have unknown amounts. Other verified claims can still import.
- When a reassessment has no payment date, SCUPA clears the old date and
  keeps it in the timeline. If a PDF contains several claims and just one
  payment date, SCUPA can apply that date to all of them. Check that it
  applies to each claim.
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
- When SCUPA recognises the MembersWorld maintenance notice during sign-in or
  on a claims page, it stops sync and asks you to try later. The agent API
  reports `BUPA_MAINTENANCE`. A PDF download that returns HTTP 503 still
  follows the usual retry rules. Login, MFA and first import confirmations
  remain manual.

## Upgrade

1. Close SCUPA and make a private copy of the entire original archive folder.
   Keep it if you may return to 0.4.0, which cannot read views saved with the
   new month filter.
2. Open the original archive in 0.4.1 and create a new verified backup.
   An older backup can pass verification even if it omitted files because
   of differences in capitalisation.
3. Choose **Archive options → Recheck saved PDFs** to apply the import fixes
   offline, then inspect **Archive help**. A recheck cannot recover missing
   documents or infer an unknown amount.

The Windows x64 release is unsigned. It requires Windows 10 or 11 and uses
installed Edge or Chrome for sync. Earlier checks on Windows 11 x64 build
26300 used synthetic data. A fresh Windows installation and live household
sync remain unverified. See [validation](VALIDATION.md).

The package includes Electron's shared FFmpeg library under LGPL-2.1-or-later.
The matching source, patches, build materials and licence are in
`resources/ffmpeg`. Xpdf's GPL v3 source and notices are in `resources/xpdf`.
