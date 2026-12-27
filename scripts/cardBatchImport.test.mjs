// node --test scripts/cardBatchImport.test.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const {
  CustomCardError,
  formatBatchImportSummary,
  formatCustomCardError,
  formatSingleCardImportError,
  formatWholeZipOutcome,
  sanitizeCardExportFileName,
} = await server.ssrLoadModule("/src/cards/index.ts");

test("formatBatchImportSummary routes 提示 states to info tone and all-failed to error tone", () => {
  assert.equal(formatBatchImportSummary({ imported: 1, skipped: 0, failed: 0, singleCardName: "A" }).tone, "info");
  assert.equal(formatBatchImportSummary({ imported: 3, skipped: 0, failed: 0 }).tone, "info");
  assert.equal(formatBatchImportSummary({ imported: 0, skipped: 2, failed: 0 }).tone, "info");
  assert.equal(formatBatchImportSummary({ imported: 2, skipped: 1, failed: 1 }).tone, "info");
  assert.equal(formatBatchImportSummary({ imported: 0, skipped: 0, failed: 2 }).tone, "error");
});

test("typed CustomCardError maps to friendly Chinese categories without leaking raw internals", () => {
  const ver = formatSingleCardImportError(new CustomCardError("unsupported_version", "schemaVersion 99"));
  assert.equal(ver.tone, "error");
  assert.doesNotMatch(ver.message, /99|schemaVersion/);

  const fmt = formatSingleCardImportError(new CustomCardError("invalid_format", "missing card.json"));
  assert.equal(fmt.tone, "error");
  assert.doesNotMatch(fmt.message, /card\.json/);

  const corrupt = formatSingleCardImportError(new Error("raw internal error xyz"));
  assert.equal(corrupt.tone, "error");
  assert.doesNotMatch(corrupt.message, /xyz|raw internal/);

  const emptyZip = formatWholeZipOutcome(new CustomCardError("zip_empty", "empty"));
  assert.equal(emptyZip.tone, "info");
  assert.equal(emptyZip.title, "提示");

  const oversize = formatCustomCardError(new CustomCardError("entry_oversize", "", { fileName: "big.gccard", limitMb: 64 }));
  assert.equal(oversize.tone, "error");
  assert.match(oversize.message, /big\.gccard/);
  assert.match(oversize.message, /64 MB/);

  assert.equal(sanitizeCardExportFileName("a/b:c*d"), "a_b_c_d.gccard");
});
