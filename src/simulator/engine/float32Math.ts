/**
 * Single-precision arithmetic as the original's native code performs it: each operand is rounded to float32, and
 * so is the result.
 */
type Vector3 = readonly [number, number, number];

export function f32(value: number): number { return Math.fround(value); }
export function add(left: number, right: number): number { return f32(f32(left) + f32(right)); }
export function subtract(left: number, right: number): number { return f32(f32(left) - f32(right)); }
export function multiply(left: number, right: number): number { return f32(f32(left) * f32(right)); }
export function divide(left: number, right: number): number { return f32(f32(left) / f32(right)); }

export function addVector(left: Vector3, right: Vector3): [number, number, number] {
  return [add(left[0], right[0]), add(left[1], right[1]), add(left[2], right[2])];
}
export function subtractVector(left: Vector3, right: Vector3): [number, number, number] {
  return [subtract(left[0], right[0]), subtract(left[1], right[1]), subtract(left[2], right[2])];
}
export function scaleVector(value: Vector3, scalar: number): [number, number, number] {
  return [multiply(value[0], scalar), multiply(value[1], scalar), multiply(value[2], scalar)];
}
