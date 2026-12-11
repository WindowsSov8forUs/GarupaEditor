import { Container, GlProgram, Graphics, Mesh, MeshGeometry, Shader, Texture, TilingSprite } from "pixi.js";
import type { MoviePreparedResource, MovieResourceProfile, PreparedSessionMovieResource } from "../movieContracts";
import type { OriginalMovieLayout } from "../../scene/originalSurfaceLayout";

// The MV scene both movie backends build: the live movie (PixiMvLiveBackend) and the video export's
// (PixiMvExportBackend) differ in how the movie's frames reach its texture, not in the stage around it.

export const PIXI_MV_LIVE_STAGE_LABEL = "GarupaSimulatorMvLive";
export const PIXI_MV_LIVE_SPRITE_LABEL = "GarupaSimulatorMvLiveVideo";
export const PIXI_MV_LIVE_DARK_COVER_LABEL = "GarupaSimulatorMvLiveDarkCover";
export const PIXI_MV_LIVE_BACKGROUND_LABEL = "GarupaSimulatorMvLiveBackground";
// InGameMovie prefab widgets (authored units, centred siblings of the movie-only vertical fit).
export const ORIGINAL_MV_BACKGROUND_SIZE = [1400, 1010] as const;
export const ORIGINAL_MV_DARK_COVER_SIZE = [1334, 1002] as const;

// The scene is composed in linear colour: its textures are sRGB-format, which the GPU linearises as it samples
// them. A video frame cannot be given that format: the browser then converts every frame on the CPU instead of
// copying it on the GPU (a 1080p60 movie held the page near ten frames a second). The movie's texture is
// therefore an ordinary one, and this shader linearises what it samples.
let movieProgram: GlProgram | null = null;
/** The movie's quad: `width` by `height` from its own origin, drawing `texture` as linear colour. */
export function createMovieMesh(texture: Texture, width: number, height: number): { mesh: Mesh<MeshGeometry, Shader>; shader: Shader } {
  movieProgram ??= GlProgram.from({ name: "garupa-mv-live-srgb-video", vertex: `
    in vec2 aPosition; in vec2 aUV; out vec2 vUV;
    uniform mat3 uProjectionMatrix; uniform mat3 uWorldTransformMatrix; uniform mat3 uTransformMatrix;
    void main() { vec3 p = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(aPosition, 1.0);
      gl_Position = vec4(p.xy, 0.0, 1.0); vUV = aUV; }`, fragment: `
    in vec2 vUV; out vec4 finalColor; uniform sampler2D uTexture; uniform vec4 uColor;
    float srgbChannelToLinear(float value) {
      return value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4);
    }
    void main() {
      vec3 encoded = texture(uTexture, vUV).rgb;
      // A movie is opaque. uColor is the quad's premultiplied tint and alpha, as a Sprite applies it.
      finalColor = vec4(srgbChannelToLinear(encoded.r), srgbChannelToLinear(encoded.g), srgbChannelToLinear(encoded.b), 1.0) * uColor;
    }`,
  });
  const shader = new Shader({ glProgram: movieProgram, resources: { uTexture: texture.source, uSampler: texture.source.style } });
  const mesh = new Mesh({ texture, shader, geometry: new MeshGeometry({
    positions: new Float32Array([0, 0, width, 0, width, height, 0, height]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  }) });
  return { mesh, shader };
}
export function destroyMovieMesh(mesh: Mesh<MeshGeometry, Shader>, shader: Shader | null): void {
  mesh.removeFromParent();
  // The program is shared with the next session's movie; only this quad's bindings and geometry go.
  shader?.destroy(false);
  mesh.geometry.destroy(true);
  mesh.destroy({ children: false });
}

/** The movie quad, the tiled `bg_movie_black` under it and the dark cover over it, as the stage holds them. */
export interface MovieSceneOwners {
  readonly sprite: Mesh<MeshGeometry, Shader>;
  readonly spriteShader: Shader;
  readonly background: TilingSprite;
  readonly darkCover: Graphics;
}

/**
 * Whether a prepare's inputs can build the scene: one resource object whose owned bytes, if any, are a Uint8Array, an
 * original movie layout with finite numbers and a positive size and unit, and a background texture not destroyed.
 */
export function movieSceneInputValid(resource: PreparedSessionMovieResource, layout: OriginalMovieLayout,
  backgroundTexture: Texture): boolean {
  return resource !== null && typeof resource === "object" &&
    (resource.bytes === null || resource.bytes instanceof Uint8Array) &&
    Number.isFinite(layout.x) && Number.isFinite(layout.y) &&
    Number.isFinite(layout.width) && layout.width > 0 &&
    Number.isFinite(layout.height) && layout.height > 0 &&
    Number.isFinite(layout.unitPixels) && layout.unitPixels > 0 &&
    backgroundTexture instanceof Texture && !backgroundTexture.destroyed;
}

/** Whether the prepared movie is the one its profile describes: the owned byte length, the duration and the size. */
export function movieMatchesProfile(resource: PreparedSessionMovieResource, profile: MovieResourceProfile,
  prepared: MoviePreparedResource): boolean {
  return (resource.bytes === null || resource.bytes.byteLength === profile.byteLength) &&
    prepared.metadata.durationSeconds === profile.durationSeconds &&
    prepared.metadata.width === profile.width &&
    prepared.metadata.height === profile.height;
}

/** Whether `alpha` is a dark-cover alpha: a unit value held exactly as a Float32, as the engine passes it. */
export function isMovieDarkCoverAlpha(alpha: number): boolean {
  return Number.isFinite(alpha) && alpha >= 0 && alpha <= 1 && Object.is(alpha, Math.fround(alpha));
}

/**
 * Builds the scene around the movie's `texture` into `stage`: the movie quad at the layout (hidden), the background
 * tiled from the widget's bottom-left corner as NGUI tiles, and the dark cover (hidden, alpha 0), in drawing order.
 * What it built before a failure is destroyed (dark cover, background, movie quad) and the failure is thrown on; the
 * texture and its source stay the caller's.
 */
export function buildMovieScene(stage: Container, layout: OriginalMovieLayout, backgroundTexture: Texture,
  texture: Texture): MovieSceneOwners {
  let sprite: Mesh<MeshGeometry, Shader> | null = null;
  let spriteShader: Shader | null = null;
  let darkCover: Graphics | null = null;
  let background: TilingSprite | null = null;
  try {
    ({ mesh: sprite, shader: spriteShader } = createMovieMesh(texture, layout.width, layout.height));
    sprite.label = PIXI_MV_LIVE_SPRITE_LABEL;
    sprite.position.set(layout.x, layout.y);
    sprite.eventMode = "none";
    sprite.visible = false;
    sprite.alpha = 1;
    const unit = layout.unitPixels;
    const centerX = layout.x + layout.width / 2;
    const centerY = layout.y + layout.height / 2;
    const [backgroundWidth, backgroundHeight] = ORIGINAL_MV_BACKGROUND_SIZE;
    background = new TilingSprite({ texture: backgroundTexture, label: PIXI_MV_LIVE_BACKGROUND_LABEL,
      width: backgroundWidth * unit, height: backgroundHeight * unit });
    background.position.set(centerX - backgroundWidth * unit / 2, centerY - backgroundHeight * unit / 2);
    background.tileScale.set(unit, unit);
    // NGUI tiles from the widget's bottom-left corner.
    background.tilePosition.set(0, (backgroundHeight % backgroundTexture.height) * unit);
    background.eventMode = "none";
    const [coverWidth, coverHeight] = ORIGINAL_MV_DARK_COVER_SIZE;
    darkCover = new Graphics({ label: PIXI_MV_LIVE_DARK_COVER_LABEL })
      .rect(centerX - coverWidth * unit / 2, centerY - coverHeight * unit / 2, coverWidth * unit, coverHeight * unit)
      .fill({ color: 0x000000 });
    darkCover.eventMode = "none";
    darkCover.visible = false;
    darkCover.alpha = 0;
    stage.addChild(background, sprite, darkCover);
    return { sprite, spriteShader, background, darkCover };
  } catch (error) {
    try { darkCover?.destroy({ children: false }); } catch { /* the build failure stays primary */ }
    try { background?.destroy({ children: false }); } catch { /* the build failure stays primary */ }
    try { if (sprite !== null) destroyMovieMesh(sprite, spriteShader); } catch { /* the build failure stays primary */ }
    throw error;
  }
}

/**
 * Destroys a built scene's owners as disposal takes them: dark cover, movie quad, background. Each goes through
 * `attempt`, which runs it (by default ignoring a throw) so one failing does not keep the others. The background's
 * texture belongs to the renderer's leased common resources and is not destroyed.
 */
export function destroyMovieScene(
  owners: { darkCover: Graphics | null; sprite: Mesh<MeshGeometry, Shader> | null; spriteShader: Shader | null;
    background: TilingSprite | null },
  attempt: (part: "dark-cover" | "sprite" | "background", destroy: () => void) => void = (_part, destroy) => {
    try { destroy(); } catch { /* cleanup continues */ }
  },
): void {
  attempt("dark-cover", () => owners.darkCover?.destroy({ children: false }));
  attempt("sprite", () => { if (owners.sprite !== null) destroyMovieMesh(owners.sprite, owners.spriteShader); });
  attempt("background", () => owners.background?.destroy({ children: false }));
}
