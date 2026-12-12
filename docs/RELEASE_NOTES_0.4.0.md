# BUPA SCUPA 0.4.0

[Portable EXE](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.0/bupa-scupa-x64.exe) ·
[Application ZIP](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.0/bupa-scupa-0.4.0-x64.zip) ·
[Source ZIP](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.0/bupa-scupa-0.4.0-source.zip) ·
[SHA-256 checksums](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.0/SHA256SUMS.txt)

## Follow changes to your claims

- Open **Recent changes** to see additions and reassessments across sessions.
  Marking a change as seen leaves its assessment review status alone.
- Open **Claim timeline** to trace updates, follow-ups and their dates. Where a
  saved statement is available, SCUPA checks its contents and claim reference
  before opening it.
- Select dashboard totals or group filtered claims by member, provider or month.
  **Possible shortfall** flags differences for review only when the currencies
  match. Check the invoice and statement before assuming a balance is due.
- Large lists display 100 claims at a time. CSV export includes every matching
  claim in the selected order.

## Import and recovery

- Conflicting statements with no clear later payment date go to review. Existing
  payments are preserved and new claims show unknown amounts. Other verified
  claims can still import.
- Normal sync revisits up to five priority claims and three other older claims
  per member in addition to its usual checks. **Refresh all claims** still
  downloads every available claim again.
- **Archive options** can check the archive, create a backup and verify it.
  **Restore a backup** creates a separate copy and leaves the original intact.
  Backups contain unencrypted personal information. Keep them private.

## Upgrade

1. Close SCUPA and back up the complete archive before replacing the app.
2. Open the existing archive in 0.4.0. Choose **Archive options → Recheck saved
   PDFs** to link existing assessments to saved statements. This works offline.
3. Check **Archive help** for statements that need review. The timeline starts
   from recorded changes and cannot reconstruct earlier events.

The agent API remains at v1. See [archive and recovery](ARCHIVE.md) for backup
coverage, revision handling and limitations.

## Windows requirements and testing

The unsigned Windows x64 build requires Windows 10 or 11. Sync uses an installed
copy of Edge or Chrome and requires manual sign-in and member confirmation.
The release build was tested on Windows 11 x64 build 26300. MembersWorld maintenance
prevented completion of a fresh household sync and comparison with live statements.
Testing on a fresh Windows installation is also outstanding. See
[validation](VALIDATION.md) for details.

The app includes Electron's shared FFmpeg library under LGPL-2.1-or-later.
The matching source, patches, build materials and licence are in
`resources/ffmpeg`. Xpdf's GPL v3 source and notices are in `resources/xpdf`.
