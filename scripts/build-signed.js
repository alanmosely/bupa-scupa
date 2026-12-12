// Explicit Windows certificate-store build. Never publish or load a key file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const script = fileURLToPath(import.meta.url);
const root = path.dirname(path.dirname(script));
export function signingConfig(thumbprint) {
  assert.ok(
    typeof thumbprint === 'string' && /^[a-f0-9]{40}$/i.test(thumbprint),
    'Supply the public SHA-1 thumbprint of an approved Windows code-signing certificate.',
  );
  const { build } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  // The SHA-1 fingerprint identifies the certificate. Sign the actual files with SHA-256.
  return {
    ...build,
    forceCodeSigning: true,
    win: {
      ...build.win,
      signExecutable: true,
      signtoolOptions: {
        certificateSha1: thumbprint.toUpperCase(),
        signingHashAlgorithms: ['sha256'],
      },
    },
  };
}
function run(program, args, env = process.env) {
  const result = spawnSync(program, args, { cwd: root, env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error('Signed build stopped at ' + args[0] + '. Do not distribute these files.');
}
async function main() {
  const config = signingConfig(process.argv[2]);
  assert.equal(process.argv.length, 3, 'Supply only a public certificate thumbprint.');
  assert.equal(process.platform, 'win32', 'Signing requires the Windows certificate store.');
  assert.ok(
    !process.env.CSC_LINK && !process.env.WIN_CSC_LINK,
    'Use the Windows certificate store only.',
  );
  const thumbprint = config.win.signtoolOptions.certificateSha1;
  run(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      String.raw`
 $ErrorActionPreference = 'Stop'
 $now = Get-Date
 $valid = @(Get-ChildItem -Path Cert:\CurrentUser\My,Cert:\LocalMachine\My -CodeSigningCert |
   Where-Object { $_.Thumbprint -eq $env:SCUPA_EXPECTED_SIGNER -and $_.HasPrivateKey -and $_.NotBefore -le $now -and $_.NotAfter -gt $now })
 if (!$valid.Count) { throw 'No matching, current code-signing identity. No build started.' }
 `,
    ],
    { ...process.env, SCUPA_EXPECTED_SIGNER: thumbprint },
  );
  process.chdir(root);
  process.env.SCUPA_REQUIRE_PDF_TESTS = '1';
  process.env.SCUPA_REQUIRE_FFMPEG_SOURCE = '1';
  // Commands are fixed. No certificate, file or user input goes through the shell.
  for (const command of [
    'npm run check',
    'npm run vendor',
    'npm run build:pdf',
    'npm run icon',
    'npm test',
  ])
    run('pwsh', ['-NoProfile', '-Command', command + '; exit $LASTEXITCODE']);
  const { default: builder } = await import('electron-builder');
  await builder.build({
    config,
    targets: builder.Platform.WINDOWS.createTarget(['nsis', 'zip'], builder.Arch.x64),
    publish: 'never',
  });
  run('pwsh', [
    '-NoProfile',
    '-File',
    'scripts/verify-signatures.ps1',
    '-ExpectedThumbprint',
    thumbprint,
  ]);
  for (const file of ['agent-startup-smoke.js', 'portable-overlap.js', 'agent-smoke.js'])
    run(process.execPath, ['scripts/' + file]);
  run(process.execPath, ['scripts/agent-smoke.js', '--portable']);
  run(process.execPath, ['scripts/source-release.js']);
  run(process.execPath, ['scripts/release-check.js']);
}
if (process.argv[1] && path.resolve(process.argv[1]) === script) await main();
