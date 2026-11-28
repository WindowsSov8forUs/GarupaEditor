/*
 * Where the original draws a character portrait (JP 10.2.2; GirlsBandParty-Reverse
 * artifacts/investigations/profile-result-illust-layout-10-2-2). Both CharaTexture nodes sit under a full-screen
 * panel whose origin is the screen centre: a UITexture with pivot Left, made pixel-perfect on load, so the texture's
 * left edge is at a fixed x and it is centred vertically, uncropped (the screen edge cuts what goes off it). The
 * portraits are 1024×1024 textures; the editor's display image (any size the user picks) is scaled to their height.
 * Units are design units (750 high).
 */

export const ORIGINAL_PORTRAIT_HEIGHT = 1024;

/** SoloLiveResult's CharaAnchor: its UIAnchor has no container and never runs, so the prefab's x stays at every
 * aspect ratio. The home page takes it too: the profile page's x (−832·k, pushed left as the screen widens to make
 * room for its pages) would push the image off a wide screen's left edge. */
export const PORTRAIT_LEFT = -788;

/** The display image's size when drawn as a portrait: its height the portraits', its width in proportion. */
export function portraitSize(sourceWidth: number, sourceHeight: number): { width: number; height: number; scale: number } {
  const scale = ORIGINAL_PORTRAIT_HEIGHT / sourceHeight;
  return { width: sourceWidth * scale, height: ORIGINAL_PORTRAIT_HEIGHT, scale };
}
