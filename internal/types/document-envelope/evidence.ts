/**
 * References to evidence the platform stored (`lineage@1`, `openparser@1`). A reference names the run it
 * belongs to and the digest of the stored bytes. It is not a storage key and grants nothing: whoever resolves
 * one first checks that the caller may read that run, then builds the key and checks the digest.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { buildS3PathSuffix, stepArtifactIdFromStepExecutionId } from '../storage/s3-paths';

export const EvidenceRefSchema = z.strictObject({
  artifactId: z.string().min(1).max(2_048),
  /** SHA-256 of the stored bytes, in hex. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;

const ARTIFACTS = {
  lineage: 'automations/:automationId/runs/:runId/step-artifacts/:stepArtifactId/lineage.json',
  'parsed-document':
    'automations/:automationId/runs/:runId/step-artifacts/:stepArtifactId/parsed-document.json',
  'rendered-pdf':
    'automations/:automationId/runs/:runId/step-artifacts/:stepArtifactId/rendered.pdf',
} as const;
export type EvidenceArtifact = keyof typeof ARTIFACTS;

export interface EvidenceArtifactId {
  runId: string;
  stepArtifactId: string;
  artifact: EvidenceArtifact;
}

const SEGMENT = /^[A-Za-z0-9_-]+$/;

export function runEvidenceArtifactId(input: {
  runId: string;
  stepExecutionId: string;
  artifact: EvidenceArtifact;
}): string {
  if (!SEGMENT.test(input.runId))
    throw new Error('The run id cannot be part of an evidence reference');
  return `run/${input.runId}/${stepArtifactIdFromStepExecutionId(input.stepExecutionId)}/${input.artifact}`;
}

/** The parts of an artifact id, or undefined when the platform did not make it. */
export function parseEvidenceArtifactId(artifactId: string): EvidenceArtifactId | undefined {
  const parts = artifactId.split('/');
  const [scope, runId, stepArtifactId, artifact] = parts;
  if (parts.length !== 4 || scope !== 'run' || !runId || !stepArtifactId || !artifact) return;
  if (!SEGMENT.test(runId) || !SEGMENT.test(stepArtifactId)) return;
  if (!Object.hasOwn(ARTIFACTS, artifact)) return;
  return { runId, stepArtifactId, artifact: artifact as EvidenceArtifact };
}

/** The tenant-relative storage key of an artifact. Check first that the caller may read `id.runId`. */
export function evidenceStorageSuffix(
  id: EvidenceArtifactId,
  run: { automationId: string }
): string {
  return buildS3PathSuffix(ARTIFACTS[id.artifact], {
    automationId: run.automationId,
    runId: id.runId,
    stepArtifactId: id.stepArtifactId,
  });
}

export const sha256Hex = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));
export const textSha256 = (text: string): string => sha256Hex(new TextEncoder().encode(text));

/** The bytes to store for an artifact and their digest. */
export function serializeEvidence(value: unknown): { bytes: Uint8Array; sha256: string } {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return { bytes, sha256: sha256Hex(bytes) };
}

/** Throws when the stored bytes are not the ones the reference was made for. */
export function assertEvidenceDigest(bytes: Uint8Array, ref: EvidenceRef): void {
  if (sha256Hex(bytes) !== ref.sha256)
    throw new Error('The stored evidence does not match its reference.');
}
