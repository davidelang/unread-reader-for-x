/**
 * Build channel for the unpacked-only Testing button.
 *
 * scripts/build.js replaces __IS_PACKED_BUILD__ with true when it runs with
 * CWS_PACKED=1 (the release zip made by ./build) and with false otherwise
 * (npm run build, the dist/ folder loaded unpacked). Source imported directly
 * by tests has no replacement, so it counts as unpacked.
 */
export const IS_PACKED_BUILD =
  typeof __IS_PACKED_BUILD__ !== "undefined" ? __IS_PACKED_BUILD__ === true : false;

/**
 * True only for an unpacked build. Both conditions must hold:
 * - the build was not made as packed (IS_PACKED_BUILD), so a release zip
 *   loaded unpacked by hand still hides the Testing button;
 * - the installed manifest has no update_url, which the Chrome Web Store adds
 *   to store installs, so a dist/ folder zipped and uploaded by hand still
 *   hides it once installed from the store.
 */
export function isUnpackedBuild({ packed = IS_PACKED_BUILD, runtime } = {}) {
  if (packed) return false;
  let api = runtime;
  if (api === undefined) {
    try {
      api = globalThis.chrome?.runtime;
    } catch {
      api = undefined;
    }
  }
  let updateUrl = "";
  try {
    updateUrl = api?.getManifest?.()?.update_url || "";
  } catch {
    updateUrl = "";
  }
  return !updateUrl;
}
