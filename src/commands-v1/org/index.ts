/** Lane O: organization and reference commands (completion is the kernel's). */
import { api } from './api';
import { authCommands } from './auth';
import { completionCommand } from './completion';
import { docsCommands } from './docs';
import { emailServersCommands } from './email-servers';
import { modelsList } from './models';
import { projectsList } from './projects';
import { reviewsCommands } from './reviews';
import { routesCommands } from './routes';
import { skillCommands } from './skill';
import { variablesCommands } from './variables';

export const orgCommands = [
  ...reviewsCommands,
  ...variablesCommands,
  projectsList,
  modelsList,
  ...emailServersCommands,
  ...routesCommands,
  ...authCommands,
  ...docsCommands,
  ...skillCommands,
  api,
  completionCommand,
];
