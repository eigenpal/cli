/** Lane L: release, promote, rollback, releases. */
import { promote } from './promote';
import { release } from './release';
import { releasesCommands } from './releases';
import { rollback } from './rollback';

export const lifecycleCommands = [release, promote, rollback, ...releasesCommands];
