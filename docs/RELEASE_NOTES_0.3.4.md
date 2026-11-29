# BUPA SCUPA 0.3.4

This patch corrects statement imports and archive selection.

- Distinct invoices under repeated claim headings are retained. Conflicting
  invoice identities, currencies, recipients or dates require review.
- Conversion summaries are checked across the claims they cover, and payment
  dates stay with their assessments.
- Sync retains historical member references when checking ownership.
- Archive selection validates a folder before switching, preserves the current
  view when selection is cancelled, and allows recovery after a loading error.

Back up the complete archive before upgrading. Use **Archive options → Recheck
saved PDFs** to apply the import corrections to existing saved statements.
Review any claims reported in Archive help.

The Windows binaries are unsigned. A fresh Windows installation and a new live
end-to-end household sync remain untested. Windows 10/11 x64 and installed
Edge or Chrome are required for sync.
