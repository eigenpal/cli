/**
 * LLM judge helpers for YAML workflow evaluators (`llm-judge`).
 *
 * `judgeScoreJson` / `judgeLabelJson` send actual/expected output as JSON text blocks and use the
 * caller's `AIClient` — any configured LLM provider works.
 */

import type { AIClient, ReasoningEffort } from '../client/ai-client';
import { DETERMINISTIC_SEED } from '../llm-determinism';

/** Parameters shared by both JSON judge helpers. */
interface JudgeJsonBaseParams {
  /** AIClient used to dispatch the judge call. Any configured provider works. */
  client: AIClient;
  /** Optional model override; defaults to `client.defaultModel`. */
  model?: string;
  /** Optional reasoning effort; omit to use the selected model's default. */
  reasoningEffort?: ReasoningEffort;
  /** Free-form evaluation criteria injected into the system prompt. */
  promptExtension: string;
  /** Actual workflow execution result (any JSON-serialisable value). */
  actualJson: unknown;
  /** Expected output from the eval example, if set. */
  expectedJson?: unknown;
  /**
   * What the run was given (the example's input.json, with the text of its readable files), so the judge
   * can check the output against its source. Left out when the selected values already carry it.
   */
  inputJson?: unknown;
  /**
   * Image files among the files shown (`{ "$file": ..., "image": true }`), sent as images in the order
   * listed. Only for a model that reads images.
   */
  images?: ReadonlyArray<{ file: string; data: string; mimeType: string }>;
  /** Image files of the run input left out because the model does not read images. */
  imagesNotShown?: readonly string[];
}

/**
 * Seed sent with every judge call, the one `ai.extract` sends too (`DETERMINISTIC_SEED`). Temperature is
 * pinned by the client (`DETERMINISTIC_TEMPERATURE`) wherever the model accepts one.
 */
export const JUDGE_SEED = DETERMINISTIC_SEED;

/**
 * The most of the run input (as JSON, file text included) a judge is shown. The input goes with every judge
 * by default, so a large input.json must not blow the model's context or the cost of each call.
 */
export const MAX_JUDGE_INPUT_CHARS = 150_000;

/** Sentences every judge's system prompt carries, so a verdict rests on what the judge was shown. */
const GROUNDING =
  'Judge only against the evaluation criteria and the data you are given. ' +
  'A value in the actual output that appears in the run input or in the criteria is not invented.';

export interface JudgeScoreResult {
  score: number;
  rationale: string;
  rawOutput: string;
}

export interface JudgeLabelResult {
  label: string;
  rationale: string;
  rawOutput: string;
}

// --- Prompt builders (exported for testing) ---

export function buildContinuousJudgeSystemPrompt(promptExtension: string): string {
  const criteria = promptExtension.trim();
  const header =
    'You are a workflow output evaluator. ' +
    'Return a numeric `score` in [0, 1] (1.0 = fully passes, 0.0 = completely fails) ' +
    'and a one-sentence `rationale`. ' +
    GROUNDING;

  if (criteria) {
    return `${header}\n\n--- Evaluation criteria ---\n${criteria}\n---`;
  }
  return header;
}

export function buildDiscreteJudgeSystemPrompt(promptExtension: string, labels: string[]): string {
  const criteria = promptExtension.trim();
  const labelList = labels.map((l) => `"${l}"`).join(', ');
  const header =
    'You are a workflow output evaluator. ' +
    `Pick exactly one \`label\` from: ${labelList}. ` +
    'Also return a one-sentence `rationale`. ' +
    GROUNDING;

  if (criteria) {
    return `${header}\n\n--- Evaluation criteria ---\n${criteria}\n---`;
  }
  return header;
}

/** The judge call's content: the JSON sections as text, with the image files attached in order. */
function judgeContent(
  params: JudgeJsonBaseParams
): string | { text: string; images: Array<{ data: string; mimeType: string }> } {
  const text = buildJsonUserContent(params.actualJson, params.expectedJson, params.inputJson);
  const notes: string[] = [];
  if (params.images?.length)
    notes.push(
      `## Images\nThe files marked \`"image": true\` above are attached as images, in this order:\n${params.images
        .map((image, index) => `${index + 1}. ${image.file}`)
        .join('\n')}`
    );
  if (params.imagesNotShown?.length)
    notes.push(
      `## Images not shown\nThese files of the run input are images, which you cannot see here: ${params.imagesNotShown.join(', ')}. Do not count against the output what only they could confirm.`
    );
  const full = notes.length ? `${text}\n\n${notes.join('\n\n')}` : text;
  return params.images?.length
    ? {
        text: full,
        images: params.images.map((image) => ({ data: image.data, mimeType: image.mimeType })),
      }
    : full;
}

/** The run input as a judge is shown it, up to `MAX_JUDGE_INPUT_CHARS`. */
export function runInputText(inputJson: unknown): string {
  return JSON.stringify(inputJson, null, 2) ?? '';
}

function buildJsonUserContent(
  actualJson: unknown,
  expectedJson: unknown | undefined,
  inputJson?: unknown
): string {
  const sections: string[] = [];
  if (inputJson !== undefined && inputJson !== null) {
    const json = runInputText(inputJson);
    const shown =
      json.length > MAX_JUDGE_INPUT_CHARS
        ? `${json.slice(0, MAX_JUDGE_INPUT_CHARS)}\n… (the rest of the run input is left out: it is too long to show)`
        : json;
    sections.push(`## Run input (what the automation was given)\n\`\`\`json\n${shown}\n\`\`\``);
  }
  sections.push(`## Actual output\n\`\`\`json\n${JSON.stringify(actualJson, null, 2)}\n\`\`\``);
  if (expectedJson !== undefined && expectedJson !== null) {
    sections.push(
      `## Expected output\n\`\`\`json\n${JSON.stringify(expectedJson, null, 2)}\n\`\`\``
    );
  }
  return sections.join('\n\n');
}

const SCORE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    score: { type: 'number', minimum: 0, maximum: 1 },
    rationale: { type: 'string' },
  },
  required: ['score', 'rationale'],
};

function buildLabelSchema(labels: string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      label: { type: 'string', enum: labels },
      rationale: { type: 'string' },
    },
    required: ['label', 'rationale'],
  };
}

/** Prefer the provider's raw response string for tracing; fall back to the parsed payload. */
function serializeJudgeResponse(response: {
  data: Record<string, unknown>;
  outputResponse?: string;
}): string {
  return response.outputResponse ?? JSON.stringify(response.data);
}

/**
 * Continuous-mode judge: evaluates actual output and returns a score in [0, 1].
 *
 * The judge reads `actualJson` (and optional `expectedJson`) as JSON text blocks,
 * applies `promptExtension` as its evaluation criteria, and emits a structured
 * score + rationale.
 *
 * Throws on network / parse failures — callers should retry or record an error result.
 */
export async function judgeScoreJson(params: JudgeJsonBaseParams): Promise<JudgeScoreResult> {
  const { client, model, reasoningEffort, promptExtension } = params;

  const systemPrompt = buildContinuousJudgeSystemPrompt(promptExtension);
  const userContent = judgeContent(params);

  const response = await client.extract(userContent, {
    schema: SCORE_SCHEMA,
    prompt: systemPrompt,
    model,
    reasoningEffort,
    seed: JUDGE_SEED,
  });

  const rawScore = response.data.score;
  const score =
    typeof rawScore === 'number'
      ? rawScore
      : typeof rawScore === 'string'
        ? // A judge that answers in a language with decimal commas may write 0,9.
          parseFloat(rawScore.replace(',', '.'))
        : NaN;

  if (!Number.isFinite(score) || score < 0 || score > 1) {
    throw new Error(`judge returned invalid score: ${JSON.stringify(rawScore)}`);
  }

  return {
    score,
    rationale: typeof response.data.rationale === 'string' ? response.data.rationale.trim() : '',
    rawOutput: serializeJudgeResponse(response),
  };
}

/**
 * Discrete-mode judge: evaluates actual output and returns one of the declared labels.
 *
 * Throws if the judge emits an unrecognised label — callers typically retry once
 * before recording an error result.
 */
export async function judgeLabelJson(
  params: JudgeJsonBaseParams & { labels: string[] }
): Promise<JudgeLabelResult> {
  const { client, model, reasoningEffort, promptExtension, labels } = params;

  const systemPrompt = buildDiscreteJudgeSystemPrompt(promptExtension, labels);
  const userContent = judgeContent(params);

  const response = await client.extract(userContent, {
    schema: buildLabelSchema(labels),
    prompt: systemPrompt,
    model,
    reasoningEffort,
    seed: JUDGE_SEED,
  });

  const label = typeof response.data.label === 'string' ? response.data.label.trim() : '';
  if (!labels.includes(label)) {
    throw new Error(`judge returned unknown label: "${label}" (allowed: ${labels.join(', ')})`);
  }

  return {
    label,
    rationale: typeof response.data.rationale === 'string' ? response.data.rationale.trim() : '',
    rawOutput: serializeJudgeResponse(response),
  };
}
