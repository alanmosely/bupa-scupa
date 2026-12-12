# Release checklist

Use the version in `package.json` and `src/version.js`, with a matching `v` tag.
Publish only after the maintainer authorises it and the applicable checks below
are complete. A prerelease
must state any unfinished acceptance checks in its release notes. Current evidence and
outstanding acceptance checks are recorded in [VALIDATION.md](VALIDATION.md).

## Verify the candidate

1. Review exact dependency pins and `npm audit`. Provision the bundled tools with
   `npm run vendor`, then run the following on Windows x64. Release builds require
   the C++ tools described in [CONTRIBUTING.md](../CONTRIBUTING.md); the build
   compiles Xpdf from verified source and records its provenance.

   ```powershell
   $env:SCUPA_REQUIRE_PDF_TESTS = '1'
   $env:SCUPA_REQUIRE_FFMPEG_SOURCE = '1'
   npm test
   npm run check
   npm run test:desktop
   npm run test:portal
   npm run build
   npm run test:startup
   node scripts/smoke.js --packaged --browser --cancel-parse
   node scripts/claims-smoke.js --packaged
   node scripts/agent-smoke.js
   node scripts/agent-smoke.js --portable
   node scripts/agent-cancel-smoke.js
   node scripts/portable-overlap.js
   ```

2. Complete a manual-login sync in the packaged app using a fresh private archive.
   Confirm the household and every member, include a zero-claim profile, and
   compare downloaded statements with displayed amounts. Check cancellation,
   expired sessions and failed downloads. Keep real records and captures private.
3. Review the component evidence in [THIRD_PARTY.md](THIRD_PARTY.md) after any
   dependency change. Retain the matching FFmpeg source, patches, build materials
   and LGPL text under `resources/ffmpeg`, plus Xpdf's source and notices. Do not
   remove these directories to reduce download size.
4. Run `npm run release:source` and `npm run release:check` against the final
   artifacts. Inspect the exact staged files, source ZIP and binary contents.
   Include only reviewed source, tests, docs, assets, dependency locks and build
   configuration. Exclude archives, household settings, portal captures, the
   parent private project, caches and generated binaries from Git history.

The maintainer has excluded signing and fresh-machine testing from the current
release gates. Describe this release as unsigned and report the Windows version
actually tested. The [signing](SIGNING.md) and [clean Windows](CLEAN_WINDOWS.md)
procedures are optional future work.

For version 0.3.0, the maintainer explicitly authorised a stable release on
21 October 2026 with the fresh packaged live-sync acceptance check still
outstanding. Record that limitation in the release notes and validation evidence;
the remaining automated, packaging and publication checks still apply.

The maintainer also authorised stable version 0.3.1 on 23 October 2026 with the
same live-acceptance limitation disclosed. Keep that limitation in its notes;
all automated, packaging and publication checks remain required.

## Publish

Tag the reviewed commit in [bupa-scupa](https://github.com/alanmosely/bupa-scupa).
Attach these assets to the release:

- `bupa-scupa-x64.exe`: portable app for double-click use and the permanent download link.
- `bupa-scupa-<version>-x64.zip`: extracted app for repeated agent use.
- `bupa-scupa-<version>-source.zip`: corresponding application source.
- `SHA256SUMS.txt`: checksums of the final release files.

The builder produces one `bupa-scupa-x64.exe`; do not add a versioned duplicate.
`npm run release:source` creates the source ZIP and checksums for the three
downloads. `npm run release:check` verifies these exact files. CI uploads only
these downloads and `SHA256SUMS.txt`. Keep versioned EXEs in earlier releases
to preserve their existing links.

The README's permanent direct download uses
`/releases/latest/download/bupa-scupa-x64.exe`. A version-specific download uses
`/releases/download/v<version>/bupa-scupa-x64.exe`. Verify the permanent link
after marking a stable release as latest.

Use the matching `docs/RELEASE_NOTES_<version>.md` for the release notes. Record
actual tested platforms, limitations and signature status. Add and verify direct
download links in the README and release notes after uploading; do not present
anticipated downloads as available.

Verify private vulnerability reporting, dependency alerts and branch protection
with the required CI checks. The supplied workflows have read-only repository
permissions and do not publish releases automatically.
