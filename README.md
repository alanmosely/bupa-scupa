# BUPA SCUPA

Simple Claims Utility & Personal Archive — a free, open-source Windows app for
your household's **Bupa Global MembersWorld** claims.

Download statements, track payments, search and filter claims, and export CSV.
Your PDFs and claim history stay in an archive on your computer.

![BUPA SCUPA dashboard with fictional claims and payment totals](docs/images/dashboard.png)

## Get started

Requires Windows 10/11 x64 and Microsoft Edge or Google Chrome.

[Download the portable EXE](https://github.com/alanmosely/bupa-scupa/releases/latest/download/bupa-scupa-x64.exe)
or [get the ZIP from the latest release](https://github.com/alanmosely/bupa-scupa/releases/latest).
Open the EXE, or extract the ZIP and run `BUPA SCUPA.exe`.

1. Choose an archive folder or keep the default `Documents/BUPA SCUPA`.
2. Click **Sync with Bupa**, sign in and complete MFA in the browser.
3. Confirm your household and each member's first import. Keep both windows open
   until sync finishes.

Browse saved claims offline, filter by member or status, and open the original PDFs.
Back up your archive regularly.

SCUPA includes claim details, personal follow-ups and saved views.

Select a claim to see its dates, invoice number, payment recipient, benefit category
and current PDFs. Expand **Your follow-up** to add personal notes, the date you last
chased Bupa and a next follow-up date. **Needs attention** gathers awaiting statements, rejected
and partially paid assessments, plus claims you pin or schedule.

Open **More filters** for provider and received, treatment or payment dates, plus
additional sorting. You can also sort with the column headings. The **Views** menu
lets you save and reuse these settings for this archive.
**Export shown claims** exports the current results in the same order.

## What's new in 0.4.1

[Portable EXE](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.1/bupa-scupa-x64.exe) ·
[Application ZIP](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.1/bupa-scupa-0.4.1-x64.zip) ·
[Source ZIP](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.1/bupa-scupa-0.4.1-source.zip) ·
[SHA-256 checksums](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.1/SHA256SUMS.txt)

Version 0.4.1 flags ambiguous statement amounts, checks current PDFs against
saved checksums and catches backup omissions caused by file name capitalisation.
**Total paid** includes negative corrections. Selecting a received month
keeps your existing date filters.

Before upgrading, close SCUPA and make a private copy of your entire archive.
Read the [0.4.1 upgrade notes](docs/RELEASE_NOTES_0.4.1.md#upgrade) before
rechecking PDFs or returning to 0.4.0. The Windows x64 downloads are unsigned.
[Validation](docs/VALIDATION.md) used synthetic data on Windows 11. Live sync
and a fresh Windows installation remain unverified.

## Previous release 0.4.0

[Download the 0.4.0 EXE](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.0/bupa-scupa-x64.exe),
[application ZIP](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.0/bupa-scupa-0.4.0-x64.zip),
[corresponding source](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.0/bupa-scupa-0.4.0-source.zip)
or [SHA-256 checksums](https://github.com/alanmosely/bupa-scupa/releases/download/v0.4.0/SHA256SUMS.txt).

Version 0.4.0 adds a claim timeline, a persistent list of recent
changes and a breakdown of the filtered claims by member, provider or month.
Select a dashboard number or group to inspect the underlying claims. Shortfalls
are prompts to compare an invoice with a statement. They do not establish a debt.

Open **Archive options** to check the archive, create a verified backup or
verify an existing one. **Restore a backup** in the footer creates a separate
copy. Keep the entire backup private. See [archive and recovery](docs/ARCHIVE.md)
for coverage and limitations. Read the [0.4.0 upgrade notes](docs/RELEASE_NOTES_0.4.0.md)
before rechecking existing claims.

The Windows x64 binaries are unsigned. MembersWorld maintenance interrupted
live acceptance during sign-in. See [validation](docs/VALIDATION.md) for
the checks that passed and the remaining limitations.

## Previous version 0.3.4

[Download the 0.3.4 EXE](https://github.com/alanmosely/bupa-scupa/releases/download/v0.3.4/bupa-scupa-x64.exe),
[application ZIP](https://github.com/alanmosely/bupa-scupa/releases/download/v0.3.4/bupa-scupa-0.3.4-x64.zip),
[corresponding source](https://github.com/alanmosely/bupa-scupa/releases/download/v0.3.4/bupa-scupa-0.3.4-source.zip)
or [SHA-256 checksums](https://github.com/alanmosely/bupa-scupa/releases/download/v0.3.4/SHA256SUMS.txt).

Statement parsing retains distinct invoices under repeated claim headings, checks
conversion summaries against the claims they cover and associates payment dates
with their assessments. Conflicting invoice details require review. Sync keeps
historical member references when verifying claim ownership.

Archive selection validates a folder before switching. Cancelling selection keeps
the current view, and a loading error leaves the folder chooser available.

Back up the entire archive and close SCUPA before replacing the application.
The 0.3.4 build passed 151 automated tests with required PDF and FFmpeg checks,
packaged and portable smoke tests, concurrent portable-launch checks, and release
artifact verification on Windows 11 x64, build 26300. GitHub's uploaded asset
digests match the local checksums. The binaries are unsigned. A fresh Windows
installation and a new live end-to-end household sync remain untested. See the
[release and upgrade notes](docs/RELEASE_NOTES_0.3.4.md).

## Updating an existing archive

1. Back up your **entire archive folder**, including its PDFs, claim history and
   personal follow-up notes.
2. Close SCUPA, download the latest release and replace the old application. For
   the ZIP, extract the complete application into a new folder.
3. Open the updated app with your existing archive, then choose
   **Archive options → Recheck saved PDFs**.

Rechecking applies the parsing fixes to saved statements, refreshes assessment
reasons and builds links to related statements saved under another claim. It
works offline and needs no Bupa login or new downloads. Your saved PDFs and
personal follow-up notes are preserved. Use **View changes** after the recheck
to see any corrected records. Claims with no saved assessment statement still
need a future sync to check for one.

## Agents and scripts

Agents can query claims and payment totals through the [local JSON API](AGENT_API.md).
From a source checkout:

```powershell
node src/agent.js report --data-dir "D:\PrivateArchive"
```

Use `schema` to discover commands, `status` to inspect the archive, and `claims`
for individual records. Commands return JSON.

## Documentation

- [Archive and backups](docs/ARCHIVE.md) · [Privacy](PRIVACY.md)
- [Contributing](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md)
- [Security](SECURITY.md)

To run from source with Node.js 22.13+: `npm ci`, `npm run vendor`, then `npm start`.

Independent project, not affiliated with or endorsed by Bupa.
Licensed under [GPL-3.0-or-later](LICENSE). See [third-party notices](NOTICE).
