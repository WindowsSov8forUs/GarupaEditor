import type {
  MovieContainer,
  MovieOperationResult,
  MoviePreparedResource,
  MovieResourcePreflightAdapter,
  PreparedSessionMovieResource,
} from "../backends/movieContracts";
import {
  inspectMovieContainer,
  validateMoviePreparedResource,
} from "../backends/movieValidation";
import { sha256UpperHexAsync } from "../backends/resources/sha256";
import type { SimulatorPresentationMvPackage, SimulatorPresentationMvStoredFile } from "../public/contracts";
import {
  rejected,
  type SimulatorAssemblyResult,
} from "./result";

export async function deriveSessionMvResource(
  source: SimulatorPresentationMvPackage,
  preflight: MovieResourcePreflightAdapter,
): Promise<SimulatorAssemblyResult<PreparedSessionMovieResource>> {
  const stored = source !== null && typeof source === "object" && "stored" in source ? source.stored : null;
  if (source === null || typeof source !== "object" ||
    (stored === null
      ? !("bytes" in source) || !(source.bytes instanceof Uint8Array) || source.bytes.byteLength === 0
      : typeof stored !== "object" || !(stored.blob instanceof Blob) || stored.blob.size === 0 ||
        typeof stored.sha256 !== "string" || !/^[0-9A-F]{64}$/.test(stored.sha256)) ||
    !Number.isInteger(source.musicStartDelayMilliseconds) ||
    source.musicStartDelayMilliseconds < -0x80000000 ||
    source.musicStartDelayMilliseconds > 0x7fffffff ||
    !Number.isInteger(source.resourceLeadInMilliseconds) ||
    source.resourceLeadInMilliseconds < 0 || source.resourceLeadInMilliseconds > 0x7fffffff ||
    preflight === null || typeof preflight !== "object" ||
    typeof preflight.sha256 !== "function" || typeof preflight.prepare !== "function") {
    return rejected(
      "integrity-failure",
      "simulator.mv-live.invalid-derivation-input",
      "MV derivation requires the recipe-owned byte copy or stored file, one signed Int32 delay and one explicit local browser preflight adapter.",
    );
  }
  if (stored !== null) return deriveStoredMovie(source, stored, preflight);
  const bytes = Uint8Array.from((source as { bytes: Uint8Array }).bytes);
  const container = inspectMovieContainer(bytes);
  if (container.status !== "accepted") return fromMovie(container);
  let hashed;
  try {
    hashed = await preflight.sha256(bytes);
  } catch {
    return rejected(
      "launch-failed",
      "simulator.mv-live.sha256-threw",
      "Movie SHA-256 derivation threw before graphics mount, scheduler start or domain mutation.",
    );
  }
  if (hashed.status !== "accepted") return fromMovie(hashed);
  // The simulator's own digest of the same bytes, which the adapter's answer must equal. Computed by the
  // platform (as the BGM's is): the script implementation blocked the page for about a minute per pass.
  let expectedHash;
  try {
    expectedHash = await sha256UpperHexAsync(bytes);
  } catch {
    return rejected(
      "launch-failed",
      "simulator.mv-live.sha256-threw",
      "Movie SHA-256 derivation threw before graphics mount, scheduler start or domain mutation.",
    );
  }
  if (hashed.value !== expectedHash) {
    return rejected(
      "resource-integrity",
      "simulator.mv-live.sha256-mismatch",
      "Movie preflight SHA-256 must equal the simulator-owned byte digest before browser decode.",
    );
  }
  let prepared;
  try {
    prepared = await preflight.prepare(bytes, container.value);
  } catch {
    return rejected(
      "launch-failed",
      "simulator.mv-live.preflight-threw",
      "Movie browser preflight threw before backend, scene, mount, scheduler or engine ownership transfer.",
    );
  }
  if (prepared.status !== "accepted") return fromMovie(prepared);
  return finishDerivation(source, prepared.value, container.value, bytes, bytes.byteLength, expectedHash);
}

/**
 * A file of the host's resource store. The store wrote it under its SHA-256 and found its container by the same
 * test as inspectMovieContainer, so neither is derived again here: that would take the whole movie into script
 * memory, which handing over the file avoids. The browser's decode of the file remains this session's own check.
 */
async function deriveStoredMovie(
  source: SimulatorPresentationMvPackage,
  stored: SimulatorPresentationMvStoredFile,
  preflight: MovieResourcePreflightAdapter,
): Promise<SimulatorAssemblyResult<PreparedSessionMovieResource>> {
  if (stored.container !== "mp4" && stored.container !== "webm") {
    // The failure inspectMovieContainer gives for bytes that are neither.
    return rejected(
      "resource-decode",
      "movie.validation.unsupported-or-malformed-container",
      "MV Live bytes must be a bounded MP4 with ftyp/moov/mdat and a video sample entry, or a WebM EBML document with one supported browser video track; MIME and codec are never caller supplied.",
    );
  }
  let prepared;
  try {
    prepared = await preflight.prepare(stored.blob, stored.container);
  } catch {
    return rejected(
      "launch-failed",
      "simulator.mv-live.preflight-threw",
      "Movie browser preflight threw before backend, scene, mount, scheduler or engine ownership transfer.",
    );
  }
  if (prepared.status !== "accepted") return fromMovie(prepared);
  return finishDerivation(source, prepared.value, stored.container, null, stored.blob.size, stored.sha256);
}

function finishDerivation(
  source: SimulatorPresentationMvPackage,
  preparedResource: MoviePreparedResource,
  containerKind: MovieContainer,
  bytes: Uint8Array | null,
  byteLength: number,
  expectedHash: string,
): SimulatorAssemblyResult<PreparedSessionMovieResource> {
  const container = { value: containerKind };
  const prepared = { value: preparedResource };
  const validated = validateMoviePreparedResource(prepared.value, container.value);
  if (validated.status !== "accepted") {
    releaseQuietly(prepared.value);
    return fromMovie(validated);
  }
  const metadata = validated.value.metadata;
  if (source.resourceLeadInMilliseconds / 1000 >= metadata.durationSeconds) {
    releaseQuietly(prepared.value);
    return rejected(
      "integrity-failure",
      "simulator.mv-live.lead-in-exceeds-duration",
      "The movie file's lead-in must leave original movie content to play.",
    );
  }
  const mime = container.value === "mp4" ? "video/mp4" as const : "video/webm" as const;
  return accepted(Object.freeze({
    profile: Object.freeze({
      role: "mv-live" as const,
      logicalId: `mv-live/session/${expectedHash}`,
      byteLength,
      sha256: expectedHash,
      container: container.value,
      mime,
      durationSeconds: metadata.durationSeconds,
      width: metadata.width,
      height: metadata.height,
      musicStartDelayMilliseconds: source.musicStartDelayMilliseconds,
      resourceLeadInMilliseconds: source.resourceLeadInMilliseconds,
      fit: "contain-center-no-crop" as const,
      muted: true as const,
      loop: false as const,
      identity: "session-explicit" as const,
      signal: "host-supplied-portable" as const,
    }),
    bytes,
    prepared: validated.value,
  }));
}

function releaseQuietly(value: { release?(): void }): void {
  try { value.release?.(); } catch { /* caller receives the primary validation failure */ }
}

function fromMovie<T>(result: Exclude<MovieOperationResult<T>, { status: "accepted" }>): SimulatorAssemblyResult<never> {
  const code = result.status === "movie-resource-integrity"
    ? "resource-integrity"
    : result.status === "movie-resource-decode"
      ? "resource-decode"
      : result.status === "movie-platform-unavailable"
        ? "platform-unavailable"
        : result.status === "integrity-failure"
          ? "integrity-failure"
          : "launch-failed";
  return rejected(code, result.failure.capability, result.failure.boundary);
}

function accepted<T>(value: T): SimulatorAssemblyResult<T> {
  return Object.freeze({ status: "accepted" as const, value });
}
