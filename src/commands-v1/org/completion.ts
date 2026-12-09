import { CliError, defineCommand, emitContent, renderCompletion } from '../../kernel';
import { allCommands } from '../index';

export const completionCommand = defineCommand({
  path: 'completion',
  sdk: { local: 'Prints a shell completion script.' },
  lane: 'K',
  group: 'organization',
  summary: 'Print a shell completion script for bash, zsh or fish.',
  args: [{ name: 'shell', summary: 'bash, zsh or fish', required: true }],
  examples: [
    'eigenpal completion zsh > "${fpath[1]}/_eigenpal"',
    'eigenpal completion bash > /usr/local/etc/bash_completion.d/eigenpal',
    'eigenpal completion fish > ~/.config/fish/completions/eigenpal.fish',
  ],
  result: ['the script'],
  exitCodes: { 0: 'printed', 2: 'unknown shell: bash, zsh or fish' },
  confirm: 'read',
  content: true,
  handler: (ctx) => {
    const shell = String(ctx.args.shell);
    if (shell !== 'bash' && shell !== 'zsh' && shell !== 'fish')
      throw new CliError('invalid_value', `Unknown shell "${shell}".`, {
        hint: 'Use bash, zsh or fish.',
      });
    emitContent(renderCompletion(allCommands(), shell));
  },
});
