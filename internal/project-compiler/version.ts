/**
 * The compiler's version, kept in `@eigenpal/types` so services that only ask
 * for builds (the app's polling, git-server's push hook) need not load the
 * compiler. Equal versions turn equal sources into equal bundles, so a
 * promotion compares build digests only when the versions match (the
 * `EigenPal-Compiler` trailer). Bump it with `package.json` whenever a change
 * can alter a bundle or a compiled definition.
 */
export { PROJECT_COMPILER_VERSION as COMPILER_VERSION } from '@eigenpal/types';
