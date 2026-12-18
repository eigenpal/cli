/** Lane O: organization and reference commands (completion is the kernel's). */
import { anonymizeCommands } from './anonymize';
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
import { verificationCommands } from './verification';
import { webhooksCommands } from './webhooks';

export const orgCommands = [
  ...reviewsCommands,
  ...verificationCommands,
  ...variablesCommands,
  ...webhooksCommands,
  projectsList,
  modelsList,
  ...emailServersCommands,
  ...anonymizeCommands,
  ...routesCommands,
  ...authCommands,
  ...docsCommands,
  ...skillCommands,
  api,
  completionCommand,
];
