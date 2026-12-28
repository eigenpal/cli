import {
  AUTOMATION_FILTER,
  defineCommand,
  DRY_RUN,
  LIST_FLAGS,
  outFlag,
  TIMEOUT,
  WAIT,
} from '../../kernel';
import { experimentHandlers } from './lib/experiment-handlers';

const EXPERIMENT_ARG = { name: 'experiment', summary: 'Experiment id (evb_...)', required: true };

export const experimentsList = defineCommand({
  path: 'experiments list',
  sdk: {
    op: 'automations.experiments.list',
    params: { id: 'automation' },
    also: [
      'automations.get',
      'automations.list',
      'runs.list',
      'experiments.resolve',
      'projects.list',
    ],
  },
  lane: 'R',
  group: 'records',
  summary: 'List experiments (runs of a dataset), newest first.',
  description:
    'A pull request check whose request was merged before its evals finished stops them, and the release scores the same content on the live versions. Those stopped experiments are left out; --all lists them too.',
  flags: [AUTOMATION_FILTER, ...LIST_FLAGS],
  examples: [
    'eigenpal experiments list',
    'eigenpal experiments list --automation invoice-extraction',
    'eigenpal experiments list --limit 5',
    'eigenpal experiments list --all',
  ],
  result: [
    'items[]{id,automation,status,passed,failed,cancelled (stopped before they finished, not scored),total,score (the average, errored examples as 0),version,source (live|draft|preview),startedAt,url}',
    'nextCursor',
  ],
  exitCodes: { 0: 'listed', 4: 'not signed in: eigenpal auth login' },
  confirm: 'read',
  seeAlso: ['eigenpal experiments get <experiment>', 'eigenpal eval <automation>'],
  handler: (ctx) => experimentHandlers.list(ctx),
});

export const experimentsGet = defineCommand({
  path: 'experiments get',
  sdk: {
    op: 'automations.experiments.get',
    custom: true,
    also: ['experiments.resolve', 'automations.experiments.export', 'automations.get', 'runs.get'],
  },
  lane: 'R',
  group: 'records',
  summary: 'An experiment: passed and failed examples by field and evaluator.',
  args: [EXPERIMENT_ARG],
  flags: [
    WAIT,
    TIMEOUT,
    { name: 'failed', type: 'boolean', summary: 'Only failed examples' },
    {
      name: 'format',
      type: 'string',
      value: '<json|csv>',
      choices: ['json', 'csv'],
      summary: 'Format of --out',
    },
    outFlag('Write the results to this file, or - for stdout'),
  ],
  examples: [
    'eigenpal experiments get evb_41',
    'eigenpal experiments get evb_41 --wait',
    'eigenpal experiments get evb_41 --failed',
    'eigenpal experiments get evb_41 --format csv --out results.csv',
  ],
  result: [
    'id',
    'automation',
    'status',
    'checked',
    'summary',
    'notScored[]{evaluator,examples,file,reason} (a judge that could not read a file of these examples)',
    'ungraded',
    'passed',
    'failed',
    'errored (of failed: the run ended in an error, so nothing was scored)',
    'cancelled (stopped before they finished: not scored, not failed)',
    'total',
    'note',
    'version',
    'source (live|draft|preview)',
    'preview{branch,pullRequest,commit}',
    'score (the average, errored examples as 0)',
    'startedAt',
    'endedAt',
    'evaluators[]{name,score} (mean over every example, also with --failed)',
    'suspicions[]{field,evaluator,examples,of,says,pattern{kind,...},samples[]{example,runId,path,expected,actual}} (a finished experiment: a field wrong the same way in many examples, such as always 1,000 times the expected value: check the expected values first, the automation can be wrong too; also over every example)',
    'shown (failed with --failed: examples lists only those)',
    'examples[]{name,outcome,runStatus,error,score,failedBy,fields,evaluators[]{name,passed (false when an exact comparison found a difference; null when only the pass rule decides),score,error,label,judge (true when a model gave the score),rationale,warnings[] (what a judge did not see),reasons[] (the review routing check: what was routed wrong),differences[]{path,expected,actual},allowedExtraItems[]{path,extra} (extra array items accepted by the default items: at_least)},runId,runUrl} (by name)',
    'url',
  ],
  exitCodes: {
    0: 'shown',
    1: 'with --wait: examples failed',
    3: 'with --wait: still running when the timeout ran out',
    5: 'no such experiment: eigenpal experiments list',
  },
  confirm: 'read',
  seeAlso: ['eigenpal experiments compare <experiment> <other-experiment>'],
  handler: (ctx) => experimentHandlers.get(ctx),
});

export const experimentsCompare = defineCommand({
  path: 'experiments compare',
  sdk: {
    local: 'Compares two experiments on this machine; read each with experiments.get.',
    also: [
      'experiments.resolve',
      'automations.experiments.get',
      'automations.experiments.export',
      'automations.get',
      'runs.get',
    ],
  },
  lane: 'R',
  group: 'records',
  summary:
    'Compare an experiment (after) with a baseline (before): which examples and fields got worse, and with --outputs the outputs.',
  description:
    "The first experiment is the one checked, its values are `after`; the second is the baseline it is compared with, its values are `before` (as in `eigenpal runs compare`). An example is worse when its outcome dropped (passed, failed, errored) or an evaluator's score fell, better when neither happened and one of them rose. A model judge's score (llmJudge) moves a little on every run, so up to 0.05 is no change, and an example that failed before and passes now is not worse for a judge's lower score. --threshold <n> ignores moves of at most n for every evaluator instead (0 counts each one, a judge's too), and a judge's lower score then counts also for an example that passes now; `eigenpal eval` judges its baseline the same way. Examples are matched by their dataset name, errored ones included: an example that passed before and errored now is worse. `fields` names each field an exact comparison (exactDiff) found wrong in one experiment only: `broke` lists the examples where it was right before and is wrong now, `fixed` the other way round; `fields` of an example has the expected and the wrong value. Each experiment is judged by the expected values it ran with, so an evaluator or example known to have changed in between is in `changedEvaluators` or `changedExamples` and names no fields (not recorded: a changed `select` of an agent, options set in Studio, and often the example content of a live experiment against a draft). A field counts as right only when no part of it was wrong, in any array item; a comparison with more than 50 differences names only some. An example can break one field and fix another with the same score: its status is `changed`, not `worse`. The JSON has the same keys with or without --outputs; `differences` of an example is null without it. Two experiments with no example in common compare nothing: exit 4, error code not_checked, the record in `result`.",
  args: [
    { ...EXPERIMENT_ARG, summary: 'The experiment to check, usually the newer one (after)' },
    {
      name: 'other-experiment',
      summary: 'The baseline to compare it with, usually the older one (before)',
      required: true,
    },
  ],
  flags: [
    { name: 'outputs', type: 'boolean', summary: 'Also compare the output of each example' },
    {
      name: 'threshold',
      type: 'number',
      value: '<n>',
      summary: "A score change of at most n counts as the same (default 0, a model judge's 0.05)",
    },
    { name: 'exit-code', type: 'boolean', summary: 'Exit 1 when an example got worse' },
  ],
  examples: [
    'eigenpal experiments compare evb_41 evb_40',
    'eigenpal experiments compare evb_41 evb_40 --outputs',
    'eigenpal experiments compare evb_41 evb_40 --exit-code',
  ],
  result: [
    'after (the first experiment)',
    'before (the second, the baseline)',
    'compared (examples both ran)',
    'same',
    'evaluators[]{name,before,after,delta}',
    'changedEvaluators[]',
    'changedExamples[]',
    'fields[]{field,evaluator,broke[],fixed[]} (example names, the most broken field first)',
    "examples[]{example,status (worse|better|changed|same),evaluators[]{name,before,after,delta,reasons{before,after} (a model judge's, or the evaluator's error, for an example worse or better)},fields[]{path,evaluator,change (broke|fixed),expected,actual (the wrong value)},differences[]{path,before,after} (null without --outputs),outcome{before,after,error} (only when it changed)}",
    'worse[]',
    'better[]',
    'onlyIn{after,before}',
  ],
  exitCodes: {
    0: 'compared',
    1: 'with --exit-code: an example got worse',
    4: 'nothing compared: no example in common',
    5: 'no such experiment',
  },
  confirm: 'read',
  seeAlso: ['eigenpal experiments get <experiment>'],
  handler: (ctx) => experimentHandlers.compare(ctx),
});

export const experimentsCancel = defineCommand({
  path: 'experiments cancel',
  sdk: {
    op: 'automations.experiments.cancel',
    custom: true,
    also: ['experiments.resolve', 'automations.experiments.get', 'automations.get', 'runs.get'],
  },
  lane: 'R',
  group: 'records',
  summary: 'Cancel a running experiment.',
  args: [EXPERIMENT_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal experiments cancel evb_41 --yes',
    'eigenpal experiments cancel evb_41 --dry-run',
    'eigenpal experiments cancel evb_41 --yes --json',
  ],
  result: ['id', 'status', 'changed', 'url'],
  exitCodes: { 0: 'cancelled', 2: 'needs --yes without a terminal', 5: 'no such experiment' },
  confirm: 'consequential',
  seeAlso: ['eigenpal experiments list'],
  handler: (ctx) => experimentHandlers.cancel(ctx),
});

export const experimentsCommands = [
  experimentsList,
  experimentsGet,
  experimentsCompare,
  experimentsCancel,
];
