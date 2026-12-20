import { notifyOriginalFontRevision } from "../components/useOriginalFontRevision";
import { listApplicationBuiltinFonts } from "./builtin/builtinResourceCatalog";

let builtinFontsPromise: Promise<void> | null = null;

/** Load all builtin UI fonts off-document and register them together so labels never swap repeatedly. */
export function loadBuiltinDocumentFonts(): Promise<void> {
  builtinFontsPromise ??= installBuiltinDocumentFonts().catch(error => {
    builtinFontsPromise = null;
    throw error;
  });
  return builtinFontsPromise;
}

async function installBuiltinDocumentFonts(): Promise<void> {
  const urls = new Map(listApplicationBuiltinFonts().map(({ slot, url }) => [slot, url]));
  const primary = urls.get("ui.font.chart-ui-primary");
  const fallback = urls.get("ui.font.chart-ui-fallback");
  const tasks: Promise<FontFace[]>[] = [];
  if (primary) {
    tasks.push(new FontFace("TTShinGoM", `url(${JSON.stringify(primary)})`, {
      weight: "400",
      style: "normal",
    }).load().then(face => [face]));
  }
  if (fallback) {
    tasks.push(fetch(fallback).then(async response => {
      if (!response.ok) throw new Error(`builtin font fetch failed: ${response.status}`);
      const bytes = await response.arrayBuffer();
      return Promise.all([
        new FontFace("GB18030", bytes, { weight: "400", style: "normal" }).load(),
        new FontFace("ChartUI", bytes, { weight: "400", style: "normal" }).load(),
      ]);
    }));
  }
  const loaded = (await Promise.all(tasks)).flat();
  for (const face of loaded) document.fonts.add(face);
  // Adding already-loaded FontFace instances does not emit loadingdone.
  if (loaded.length) notifyOriginalFontRevision();
}
