import { spawnSync } from 'node:child_process';
export function findPdftotext() {
  const bin = process.env.SCUPA_PDFTOTEXT;
  if (bin) {
    const r = spawnSync(bin, ['-v'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    if (!r.error && /pdftotext version/i.test((r.stdout || '') + (r.stderr || ''))) return bin;
  }
  throw new Error(
    'Bundled PDF reader not found. Re-download the complete BUPA SCUPA release, or run npm run vendor in a source checkout.',
  );
}

const textModes = new Map();
export function pdfToText(bin, pdfPath) {
  if (!textModes.has(bin)) {
    const help = spawnSync(bin, ['-h'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    // Xpdf's table mode keeps amounts aligned with their labels; layout mode
    // can shift a bold total or a second benefit amount onto the preceding line.
    textModes.set(
      bin,
      /-table\b/.test((help.stdout || '') + (help.stderr || '')) ? '-table' : '-layout',
    );
  }
  const r = spawnSync(bin, [textModes.get(bin), '-enc', 'UTF-8', pdfPath, '-'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`pdftotext failed on ${pdfPath}: ${(r.stderr || '').trim()}`);
  return r.stdout;
}
