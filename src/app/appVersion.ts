import { version } from "../../package.json";
import { isPrereleaseVersion } from "./updateCheck";

declare const __GARUPA_COMMIT__: string;
declare const __GARUPA_RELEASE_BUILD__: boolean;

/** The version the build was made as (the release workflow writes its tag into package.json). */
export const APP_VERSION = version;

/**
 * The version as shown: a release as it is; a pre-release with the commit it was built from; a local build (not made
 * by the release workflow) marked as such, its package.json version only the last release's.
 */
export const APP_VERSION_LABEL = !__GARUPA_RELEASE_BUILD__
  ? `${version} 开发版${__GARUPA_COMMIT__ ? ` (${__GARUPA_COMMIT__})` : ""}`
  : isPrereleaseVersion(version) && __GARUPA_COMMIT__ ? `${version} (${__GARUPA_COMMIT__})` : version;
