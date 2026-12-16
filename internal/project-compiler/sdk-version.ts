import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The SDK version the project installed (what its bundle holds), or the monorepo's. */
export function sdkVersionOf(root: string): string {
  for (const dir of [
    join(root, 'node_modules/@eigenpal/automations'),
    join(import.meta.dirname, '../../automations'),
  ]) {
    try {
      const version = (
        JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version?: string }
      ).version;
      if (version) return version;
    } catch {
      // not there
    }
  }
  return '1.0.0';
}

/**
 * What a build says when the project's SDK is from before 1.1. SDK 1.0 numbered its manifests (`schemaVersion`);
 * 1.1 has no number, so the shape tells without a version compare. What is live keeps running.
 */
export const OLD_SDK =
  'This project has @eigenpal/automations 1.0, and this EigenPal builds for 1.1. Run `eigenpal upgrade` in the project before you install the new SDK (`--dry-run` shows the changes first; it raises the SDK in package.json), then `npm install`, commit the result and push again; what is live keeps running. If your server still runs 1.0, keep the project as it is and use the CLI of that version: npx @eigenpal/cli@~1.0.0 check.';

/** Whether a manifest came from an SDK before 1.1. */
export const isOldSdkManifest = (manifest: unknown): boolean =>
  !!manifest && typeof manifest === 'object' && 'schemaVersion' in manifest;
