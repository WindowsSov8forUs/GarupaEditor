import type { ChartConstructionResult } from "../engine/chart/types";
import type { ResolvedOriginalSkinRecipe } from "../engine/skin/contracts";
import type { SimulatorResourceRequirement } from "../platform/resourceContracts";

export type SelectedSkinResourceRole =
  | "note"
  | "field"
  | "habahiro-before-field"
  | "tap-effect"
  | "habahiro-change-flash"
  | "background"
  | "tap-se"
  | "directional-note"
  | "directional-effect"
  | "directional-se"
  | "judge";

export interface SelectedSkinResourceIdentity {
  readonly role: SelectedSkinResourceRole;
  readonly logicalResource: string;
}

export interface SelectedSkinResourceInventory {
  readonly recipeIdentity: string;
  readonly resolved: ResolvedOriginalSkinRecipe;
  readonly resources: readonly SelectedSkinResourceIdentity[];
}

export interface SimulatorResourceSelection {
  readonly schemaVersion: 1;
  readonly renderingKind: "ordinary" | "habahiro";
  readonly skin: SelectedSkinResourceInventory;
  readonly requirements: readonly SimulatorResourceRequirement[];
}

const COMMON_REQUIREMENTS: readonly SimulatorResourceRequirement[] = Object.freeze([
  requirement("render.chinese-font", "fonts/chinese", ["chinese.ttf"]),
  requirement("render.sudden-line", "prefabs/bms/sudden", ["sudden-line.png"]),
  requirement("render.ordinary-profile", "portable/profiles/ordinary-render", ["profile.json"]),
  requirement("render.ordinary-visible-profile", "portable/profiles/ordinary-visible", ["profile.json"]),
  requirement("particle.default-current-exact", "portable/profiles/default-particle", [
    "profile.json", "textures.json",
    "particle-portable-textures/ordinary/Default-Particle.png",
    "particle-portable-textures/ordinary/Tex_parSet_1.png",
    "particle-portable-textures/ordinary/Tex_parSet_2.png",
    "particle-portable-textures/ordinary/effect_circle.png",
    "particle-portable-textures/ordinary/light.png",
    "particle-portable-textures/directional/Default-ParticleSystem.png",
    "particle-portable-textures/directional/directional-tex_parSet_1.png",
  ]),
  requirement("render.combo", "atlas/bms/ui/iconcombonumber", ["combo-number.png"]),
  requirement("render.rhythm-game-ui", "atlas/bms/ui/rhythmgameui", ["rhythm-game-additive.png", "rhythm-game-ui.png"]),
  requirement("render.tap-lane-effect", "atlas/bms/ui/tap-lane-effect", [
    "tap-lane-effect-1.png", "tap-lane-effect-2.png", "tap-lane-effect-3.png", "tap-lane-effect-4.png",
  ]),
  requirement("render.ui-additive-effect", "atlas/bms/ui/ui-additive-effect", ["ui-additive-effect.png"]),
  requirement("render.ui-common", "atlas/bms/ui/uicommon", ["ui-common.png"]),
  requirement("render.rank-label-font", "fonts/sgm", ["rank-label-font.ttf"]),
  requirement("render.startup-information", "prefabs/bms/information", ["startup-line-star.png", "startup-title-base.png"]),
  requirement("render.mv-background", "prefabs/bms/movie", ["movie-background.png"]),
  requirement("render.rehearsal-controls", "prefabs/bms/movetime", ["rehearsal-advance-five.png", "rehearsal-return-five.png"]),
  requirement("render.stage", "prefabs/bms/stage", ["stage-light.png", "stage-speaker.png", "stage-speaker-glow.png", "stage-psyllium.png",
    "stage-sd001001.png", "stage-sd002001.png", "stage-sd003001.png", "stage-sd004001.png", "stage-sd005001.png"]),
  requirement("render.result", "prefabs/bms/result", ["result-menu.png", "rhythmBG.png", "result-banner.png", "LoginBonus.png", "Tex_parSet_1.png", "Tex_parSet_2.png",
    "result-allperfect.png", "result-allperfect-add.png", "result-fullcombo-add.png"]),
  requirement("render.pause", "prefabs/bms/pause", [
    "countdown-1.png", "countdown-2.png", "countdown-3.png", "countdown-animation-profile.json",
  ]),
  requirement("render.score-gauge", "prefabs/bms/rhythmgamegauge/score", [
    "high-rank-kira.png", "high-rank-long-star.png", "high-rank-overlay.png", "score-hud-native-profile.json",
  ]),
  requirement("render.game-clear", "prefabs/bms/gameclear", null),
  requirement("audio.common", "sound/common", [
    "SE_RESULT_SUCCESS.mp3", "SE_RESULT_FAILED.mp3", "SE_RESULT_SCORE_COUNT.mp3", "SE_RHYTHM_CLEAR.mp3", "SE_RHYTHM_CLEAR_VO.mp3", "SE_RHYTHM_FULLCOMBO.mp3", "SE_RHYTHM_GAYA.mp3",
    "SE_RHYTHM_TAP_SKILL.mp3", "bad.mp3", "miss.mp3",
  ]),
  requirement("audio.result", "sound/result", ["after_live.mp3"]),
  requirement("audio.common-se", "sound/common-se", ["decide_1.mp3"]),
]);

export function selectSimulatorResourceRequirements(
  chart: ChartConstructionResult,
  skinRecipe: ResolvedOriginalSkinRecipe,
): SimulatorResourceSelection {
  const skin = selectResolvedSkinResourceInventory(skinRecipe);
  return Object.freeze({
    schemaVersion: 1 as const,
    renderingKind: chart.isMultiRangeNotes ? "habahiro" as const : "ordinary" as const,
    skin,
    requirements: requirementsForInventory(skin),
  });
}

/**
 * Every resource a session with this resolved Skin leases, decided by the recipe alone. The main program binds and
 * prepares exactly these before launch; the Simulator selects the same list from the same recipe.
 */
export function simulatorResourceRequirementsForSkin(
  skinRecipe: ResolvedOriginalSkinRecipe,
): readonly SimulatorResourceRequirement[] {
  return requirementsForInventory(selectResolvedSkinResourceInventory(skinRecipe));
}

function requirementsForInventory(skin: SelectedSkinResourceInventory): readonly SimulatorResourceRequirement[] {
  const leasedSkinResources = usesBuiltInExactDefaultParticles(skin.resolved)
    ? skin.resources.filter((resource) =>
        resource.role !== "tap-effect" && resource.role !== "directional-effect")
    : skin.resources;
  return Object.freeze([
    ...COMMON_REQUIREMENTS,
    ...leasedSkinResources.map((resource) => requirement(
      `skin.${resource.role}`,
      resource.logicalResource,
      null,
    )),
  ]);
}

export function selectResolvedSkinResourceInventory(
  recipe: ResolvedOriginalSkinRecipe,
): SelectedSkinResourceInventory {
  const rows: Array<readonly [SelectedSkinResourceRole, string | null]> = [
    ["note", recipe.note.logicalResource],
    ["field", recipe.field.logicalResource],
    ["habahiro-before-field", recipe.chartMode === "habahiro" ? "ingameskin/fieldskin/skin00" : null],
    ["tap-effect", recipe.tapEffect.logicalResource],
    ["habahiro-change-flash", recipe.chartMode === "habahiro" ? "ingameskin/tapeffect/habahiro" : null],
    ["background", recipe.background.logicalResource],
    ["tap-se", recipe.tapSE.logicalResource],
    ["directional-note", recipe.directional.noteLogicalResource],
    ["directional-effect", recipe.directional.effectLogicalResource],
    ["directional-se", recipe.directional.seLogicalResource],
    ["judge", recipe.judge.logicalResource],
  ];
  const seen = new Set<string>();
  const resources: SelectedSkinResourceIdentity[] = [];
  for (const [role, logicalResource] of rows) {
    if (logicalResource === null) continue;
    const identity = `${role}\u0000${logicalResource}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    resources.push(Object.freeze({ role, logicalResource }));
  }
  return Object.freeze({
    recipeIdentity: recipe.identity,
    resolved: recipe,
    resources: Object.freeze(resources),
  });
}

function usesBuiltInExactDefaultParticles(recipe: ResolvedOriginalSkinRecipe): boolean {
  return recipe.tapEffect.route === "normal" &&
    recipe.tapEffect.logicalResource === "ingameskin/tapeffect/skin00" &&
    recipe.directional.route === "normal" &&
    recipe.directional.effectVariant === "normal" &&
    recipe.directional.effectLogicalResource === "ingameskin/tapeffect/directionalflickskin00normal";
}

function requirement(
  semanticRole: string,
  logicalResource: string,
  requiredFiles: readonly string[] | null,
): SimulatorResourceRequirement {
  return Object.freeze({
    semanticRole,
    logicalResource,
    requiredFiles: requiredFiles === null ? null : Object.freeze(requiredFiles),
  });
}
