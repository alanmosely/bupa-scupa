# Bundled component review — 23 October 2026

The identified browser, FFmpeg source-delivery and Xpdf build-provenance findings
are addressed by the current packaging. Keep these checks when updating dependencies.
This records technical distribution evidence, not a legal opinion.

| Component                  | Distribution evidence                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| SCUPA                      | GPL-3.0-or-later LICENSE, NOTICE, source ZIP and build recipe                                                       |
| Electron 44.9.3            | MIT licence and Chromium aggregate notices accompany the runtime                                                    |
| Electron's FFmpeg          | Matching source, Electron patches, Opus source, build materials, LGPL text and DLL provenance in `resources/ffmpeg` |
| Playwright 1.63.0          | Apache LICENSE, NOTICE, ThirdPartyNotices.txt and dependency licences retained in app.asar                          |
| Installed Edge/Chrome      | Launched through supported Playwright channels; no sync browser is distributed                                      |
| Playwright's FFmpeg helper | Not downloaded or packaged; release checks reject the unused recorder                                               |
| Xpdf pdftotext 4.06        | Built from verified unmodified source; source, recipe, GPL texts and build provenance accompany the binary          |

## Electron and FFmpeg

Electron 44.9.3 pins Chromium 152.0.7977.167, whose DEPS pins FFmpeg revision
`2b68d2babae73714846961fb0ee47e3b3d2e39a9`. The installed DLL was compared with
Electron's official Windows x64 ZIP after verifying that ZIP against the official
release checksum manifest. Both contain the same DLL, recorded in `vendor-lock.json`.

`scripts/ffmpeg-source.js` collects and verifies the matching upstream source,
Electron's complete patch series and build scripts, Chromium's FFmpeg build support,
Opus and NASM. Electron's FFmpeg patch applies to the supplied source. The shipped
Windows configuration enables Opus and disables FFmpeg's GPL, GPLv3 and non-free
features. The ordinary Electron release uses Chrome codec branding and a shared
FFmpeg library; its optional Chromium-codec-only download is a different build.

Both binary formats include these sources and their original notices under
`resources/ffmpeg`. Its README explains the pinned upstream build and how to replace
the DLL in the extracted app. NOTICE and release notes identify FFmpeg and
its LGPL terms. SCUPA imposes no reverse-engineering restriction or runtime DLL
hash enforcement. See [FFMPEG.md](FFMPEG.md) for the inventory and build procedure.

This closes the source-delivery finding for the pinned runtime. Electron/FFmpeg
has not been rebuilt locally, and byte-for-byte reproducibility is not claimed.
The build guide requires the upstream dependency checkout and Windows toolchain;
the delivered component sources are not a complete offline Electron SDK.
The approach follows [FFmpeg's source and dynamic-linking guidance](https://ffmpeg.org/legal.html)
and the [pinned Electron release settings](https://github.com/electron/electron/blob/v44.9.3/build/args/release.gn).

Electron was updated for [GHSA-jr5w-w6x2-84p9](https://github.com/advisories/GHSA-jr5w-w6x2-84p9).
The new tagged DEPS, ordinary release arguments and official Windows x64 checksum
manifest were reviewed. FFmpeg and NASM revisions, FFmpeg patches, Opus contents
and Chromium FFmpeg build materials are unchanged. Chromium's dependency manifest
and Electron's complete tagged source are refreshed for the new runtime. The
FFmpeg DLL matches the verified official archive; its source pairing is checked
again during packaging. The dependency audit reports no known vulnerabilities.

The lockfile also updates MIT-licensed build/test dependencies to fast-uri 3.1.9
and undici 6.29.1/7.30.1 for newly reported advisories. See the
[fast-uri advisory](https://github.com/advisories/GHSA-w74x-v6f9-j3xg) and
[undici advisory](https://github.com/advisories/GHSA-4qv8-2p9j-2685).
These retain their package licences; the complete dependency audit is clear.

## Build tool security updates — 13 November 2026

The lockfile updates the ASAR inspection tool and ESLint, and pins patched
versions of minimatch and Electron Universal in the Windows build tool's
transitive dependencies. These changes address the
[glob](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) and
[minimatch](https://github.com/advisories/GHSA-g3hv-75wg-m249) advisories. These
build packages retain their MIT or Blue Oak licences and are not shipped in the
app. The packaged npm runtime dependency remains Playwright Core 1.63.0.
Electron, FFmpeg and Xpdf versions and source pins are unchanged.

## Windows build dependencies — 12 December 2026

The Windows build uses electron-builder 26.18.0 and cross-spawn 7.1.2 (MIT).
The lockfile also pins tar 8.1.8, glob 14.0.6 and minimatch 11.0.12
(Blue Oak). Source verification streams each tar entry through SHA-256 and
checks the existing content pins. Electron, FFmpeg, Xpdf and the packaged
Playwright dependency are unchanged.

The overrides align ASAR inspection and packaging on @electron/asar 4.3.2
(MIT). The Squirrel installer peer pulls in an older rimraf. Its glob override
is scoped to that unused installer. The Windows targets are NSIS and ZIP.
Revisit the overrides before enabling Squirrel or adding native modules, since
old glob callbacks and tar stream APIs differ from the current versions.

## Browser dependency

Sync uses installed Edge, falling back to Chrome, through
[Playwright's supported channels](https://playwright.dev/docs/browsers#google-chrome--microsoft-edge).
Each launch uses a fresh session; SCUPA does not copy the user's browser or profile.
Users install and update their browser through its publisher. Managed browser
policies may prevent automation. Electron's own Chromium runtime remains part of
the desktop app and retains its notices.

## Xpdf

Xpdf's README permits GPL version 2 or 3, not automatically later versions. SCUPA
distributes the unmodified reader under GPL v3, with its source and documentation.
`scripts/build-pdf.ps1` builds the text-only target with optional libraries disabled
and the MSVC runtime linked statically. It does not link Qt, FreeType, libpaper,
lcms or fontconfig. Its direct PE imports are Windows system libraries.
`resources/xpdf/BUILD.json` records the source, compiler, SDK and binary hashes.

## Automated checks

`vendor-lock.json` pins source and binary hashes. `npm run release:check` verifies
the FFmpeg DLL/source pairing, complete source directory, notices, provenance,
Xpdf hashes, exact application/source ZIP contents and release checksums. Tests
reject altered source inputs, manifests and DLLs. CI requires this coverage for
the release build. Private claim archives, personal settings and developer caches are excluded
from the public application source and release artifacts.
