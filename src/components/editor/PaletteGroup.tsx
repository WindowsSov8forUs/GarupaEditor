import type { ReactNode } from "react";
import { OriginalFormSubtitle, ORIGINAL_FORM_SUBTITLE_HEIGHT } from "../OriginalFormParts";
import { ORIGINAL_SQUARE_RADIO_BOUNDS } from "../OriginalSquareRadioButton";

export const paletteGap = 8;

/** Each group starts a new pair of columns, even if the preceding row was half full. */
export function paletteHeight(...counts: number[]) {
  const rows = counts.reduce((sum, count) => sum + Math.ceil(count / 2), 0);
  return counts.length * ORIGINAL_FORM_SUBTITLE_HEIGHT + rows * ORIGINAL_SQUARE_RADIO_BOUNDS.height
    + (counts.length + rows - 1) * paletteGap;
}

export function PaletteGroup({ title, children }: { title: string; children: ReactNode }) {
  return <div className="editor-note-grid" role="radiogroup" aria-label={title}>
    <div style={{ gridColumn: "1 / -1" }}><OriginalFormSubtitle text={title} /></div>
    {children}
  </div>;
}
