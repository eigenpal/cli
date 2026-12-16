/** Lane P: the project verbs. */
import { automationsGet, automationsList } from './automations';
import { check } from './check';
import { clone } from './clone';
import { projectsCreate } from './create';
import { dev } from './dev';
import { init, startersList } from './init';
import { link } from './link';
import { setup } from './setup';
import { status } from './status';
import { upgrade } from './upgrade';

export const projectCommands = [
  init,
  startersList,
  clone,
  link,
  projectsCreate,
  status,
  check,
  setup,
  dev,
  automationsList,
  automationsGet,
  upgrade,
];
