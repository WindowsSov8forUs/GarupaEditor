import type { OrdinaryVisibleClip } from "./resources/currentOrdinaryVisibleProfile";

/** Shared source-curve sampling for live owners and the settings preview. */
export function sampleOrdinaryVisibleClip(
  clip: Pick<OrdinaryVisibleClip, "loop" | "durationSeconds" | "curves">,
  elapsedSeconds: number,
): readonly number[] {
  const phase = clip.loop
    ? Math.fround(elapsedSeconds % clip.durationSeconds)
    : Math.fround(Math.min(elapsedSeconds, clip.durationSeconds));
  return Object.freeze(clip.curves.map((curve) => {
    if (curve.storage === "constant") return curve.value;
    let key = curve.keys[0]!;
    for (const candidate of curve.keys) {
      if (candidate.time > phase) break;
      key = candidate;
    }
    const delta = Math.fround(phase - key.time);
    let value = Math.fround(Math.fround(key.coefficients[0] * delta) + key.coefficients[1]);
    value = Math.fround(Math.fround(value * delta) + key.coefficients[2]);
    return Math.fround(Math.fround(value * delta) + key.coefficients[3]);
  }));
}

/**
 * Mix one local transform layer. Scalars (including scale) precede the final xyzw quaternion.
 * An additive layer carries its own reference sample. Unbound channels are neutral in both samples.
 */
export function composeAnimationLayer(
  pose: Float64Array, sample: ArrayLike<number>, weight: number, reference?: ArrayLike<number>,
): void {
  if (weight === 0) return;
  const q = pose.length - 4;
  for (let i = 0; i < q; i++) {
    if (!reference && weight === 1) pose[i] = sample[i]!;
    else pose[i] += weight * (sample[i]! - (reference ?? pose)[i]!);
  }
  const x = pose[q]!, y = pose[q + 1]!, z = pose[q + 2]!, w = pose[q + 3]!;
  let a = sample[q]!, b = sample[q + 1]!, c = sample[q + 2]!, d = sample[q + 3]!;
  const length = Math.hypot(a, b, c, d);
  a /= length; b /= length; c /= length; d /= length;
  if (reference) {
    // Unity 2022.3 ValueArraySub / ValueArrayAdd: inverse(reference) * sample,
    // weight only its vector part, normalize, then multiply on the right.
    const rx = reference[q]!, ry = reference[q + 1]!, rz = reference[q + 2]!, rw = reference[q + 3]!;
    const dx = (rw * a - rx * d - ry * c + rz * b) * weight;
    const dy = (rw * b + rx * c - ry * d - rz * a) * weight;
    const dz = (rw * c - rx * b + ry * a - rz * d) * weight;
    const dw = rw * d + rx * a + ry * b + rz * c;
    a = w * dx + x * dw + y * dz - z * dy;
    b = w * dy - x * dz + y * dw + z * dx;
    c = w * dz + x * dy - y * dx + z * dw;
    d = w * dw - x * dx - y * dy - z * dz;
  } else if (weight < 1) {
    const amount = x * a + y * b + z * c + w * d < 0 ? -weight : weight;
    a = x * (1 - weight) + a * amount;
    b = y * (1 - weight) + b * amount;
    c = z * (1 - weight) + c * amount;
    d = w * (1 - weight) + d * amount;
  }
  const norm = Math.hypot(a, b, c, d);
  pose[q] = a / norm; pose[q + 1] = b / norm; pose[q + 2] = c / norm; pose[q + 3] = d / norm;
}
