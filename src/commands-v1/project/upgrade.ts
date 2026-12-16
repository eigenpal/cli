import { gitFiles, upgradeProject, type ProjectUpgrade } from '@eigenpal/project-compiler';
import pc from 'picocolors';
import { defineCommand, DRY_RUN, emit, type HandlerContext } from '../../kernel';
import { requireRepo } from './lib/local';

export const upgrade = defineCommand({
  path: 'upgrade',
  sdk: { local: 'Rewrites the source of this project for SDK 1.1 on this machine.' },
  lane: 'P',
  group: 'project',
  summary: 'Move a project written for SDK 1.0 to SDK 1.1.',
  description:
    'Run it before you install the new SDK: it raises @eigenpal/automations in package.json to 1.1 (then run npm install) and rewrites the source that changed: the timeout and retry of createWorkflow become stepTimeout and stepRetry (timeout and retry now limit the whole run), an agent title becomes its description or goes, and a bare JSON Schema object in inputSchema or outputSchema is wrapped in jsonSchema(...). It reads TypeScript, never runs it. What it cannot rewrite safely is left as written and named with file and line. A project whose SDK is already 1.1 or later is left as it is (its timeout and retry are the new ones); --from 1.0 says its source is still written for 1.0. A second run changes nothing. A server build of a project on SDK 1.0 is refused until you run it; what is live keeps running.',
  flags: [
    {
      name: 'from',
      type: 'string',
      value: '<1.0>',
      choices: ['1.0'],
      summary: 'Rewrite the source though the SDK in package.json is already 1.1',
    },
    DRY_RUN,
  ],
  examples: [
    'eigenpal upgrade --dry-run',
    'eigenpal upgrade',
    'eigenpal upgrade --dry-run --json',
    'eigenpal upgrade --from 1.0',
  ],
  result: [
    'applied (false with --dry-run)',
    'skipped (why nothing was done: the SDK is already 1.1 or later, or null)',
    'changes[] (one line each: file, line and what changed)',
    'left[] (what to rewrite by hand, with file and line)',
    'files[] (the files written, or that would be)',
    'changed',
    'next[]',
    'agentsToCheck[] (agents whose Studio settings 1.1 no longer reads: note them in Studio first and put them in agent.ts)',
  ],
  exitCodes: {
    0: 'upgraded, or nothing to do (also --dry-run)',
    5: 'not in a project: cd into one',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal check', 'eigenpal release <patch|minor|major|X.Y.Z>'],
  handler: runUpgrade,
});

async function runUpgrade(ctx: HandlerContext): Promise<void> {
  const repo = await requireRepo();
  const files = gitFiles(repo.root);
  const result = upgradeProject(repo.root, {
    dryRun: ctx.flags.dryRun === true,
    ...(files ? { files } : {}),
    ...(ctx.flags.from === '1.0' ? { from: '1.0' as const } : {}),
  });
  emit(result, (value) => render(value as UpgradeDocument));
}

type UpgradeDocument = ProjectUpgrade;

function render(doc: UpgradeDocument): string {
  const lines = doc.changes.map((line) => `${doc.applied ? pc.green('✓') : pc.cyan('+')} ${line}`);
  for (const line of doc.left) lines.push(`${pc.yellow('!')} ${line}`);
  const count = doc.files.length;
  lines.push(
    doc.skipped
      ? `${pc.dim('=')} ${doc.skipped}`
      : !count
        ? `${pc.dim('=')} Nothing to change: the project is on SDK 1.1.`
        : doc.applied
          ? `${pc.green('✓')} Wrote ${count} file${count === 1 ? '' : 's'}.`
          : `Nothing changed (--dry-run). Run \`eigenpal upgrade\` to write ${count} file${count === 1 ? '' : 's'}.`
  );
  if (doc.agentsToCheck.length)
    lines.push(
      `${pc.yellow('!')} 1.1 reads an agent's model effort, limits, trigger switches and email addresses from agent.ts only. If you changed any of them in Studio, put them in agent.ts before you deploy (a deploy from code that does not name them drops them): ${doc.agentsToCheck.join(', ')}`
    );
  if (doc.next.length) lines.push(`${pc.dim('Next:')} ${doc.next.join('   ')}`);
  return `${lines.join('\n')}\n`;
}
