/** Lane R: run, eval, runs, experiments. */
import { hintProbes } from '../../kernel';
import { evalCommand } from './eval';
import { experimentsCommands } from './experiments';
import { automationFolderExists } from './lib/probe';
import { run } from './run';
import { runsCommands } from './runs';

hintProbes.automationExists = (name) => automationFolderExists(name);

export const runCommands = [run, evalCommand, ...runsCommands, ...experimentsCommands];
