/**
 * Output a run shows while it executes: what a code step prints and what an
 * agent does, stored as it happens (secrets already masked) and read back as
 * run events by `GET /api/v1/runs/{id}/events`.
 */

/** One piece of a code step's output. `eigenpal` marks a note from the platform, such as truncation. */
export interface LiveOutputChunk {
  /** Order within the attempt, from 0. */
  seq: number;
  stream: 'stdout' | 'stderr' | 'eigenpal';
  text: string;
  /** ISO time the worker received it. */
  at: string;
}

/** One agent turn: a tool call it started or a message it wrote. */
export interface LiveAgentTurn {
  seq: number;
  kind: 'tool' | 'message' | 'eigenpal';
  text: string;
  at: string;
}

/** Longest single chunk or turn text. */
export const LIVE_CHUNK_CHARS = 4 * 1024;
/**
 * Most output streamed for one step attempt (or one agent run), counted as
 * the stored JSON's UTF-8 bytes; the rest is cut with a marker.
 */
export const LIVE_OUTPUT_CAP_BYTES = 64 * 1024;
/** Most agent turns kept for one run. */
export const LIVE_TURNS_CAP = 500;

export const LIVE_OUTPUT_TRUNCATED_MARKER = `[eigenpal: live output stopped after ${LIVE_OUTPUT_CAP_BYTES / 1024} KiB; the end of the output is kept on the step]`;
export const LIVE_TURNS_TRUNCATED_MARKER =
  '[eigenpal: live agent turns stopped here; the full trace is kept with the run]';
