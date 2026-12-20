import type { ReactNode } from "react";
import { MusicFilterHeading, originalMusicBandGrid as band, originalMusicBandGridLeft } from "../OriginalMusicFilterDialog";
import { ORIGINAL_SQUARE_RADIO_BOUNDS as button } from "../OriginalSquareRadioButton";

// Two columns of the filter's band grid. The heading's origin is its vertical centre.
export const paletteWidth = button.width + band.columnPitch;
export const paletteHeadingBounds = { containerLeft: originalMusicBandGridLeft + button.x, containerWidth: paletteWidth };
export const paletteGroupGap = band.lastRowToHeading - button.height / 2;

export function PaletteGroup({ title, children }: { title: string; children: ReactNode }) {
  return <div className="editor-note-grid" role="radiogroup" aria-label={title}
    style={{ paddingTop: band.headingToFirstRow - button.height / 2,
      columnGap: band.columnPitch - button.width, rowGap: band.rowPitch - button.height }}>
    <MusicFilterHeading kind="difficulty" text={title} top={0} {...paletteHeadingBounds} />
    {children}
  </div>;
}
