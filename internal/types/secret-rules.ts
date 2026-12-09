/**
 * High-confidence secret patterns (the core of Gitleaks' default ruleset plus EigenPal's own credential
 * formats). The 1.0.0 migration scans the history it publishes with them, and a dataset example whose
 * JSON matches one stays out of Git, both in the migration and on a Studio edit.
 */
export interface SecretRule {
  id: string;
  pattern: RegExp;
  /** For generic assignments: the value must look random (Shannon entropy per character). */
  minEntropy?: number;
}

export const SECRET_RULES: SecretRule[] = [
  {
    id: 'private-key',
    pattern: /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY( BLOCK)?-----/,
  },
  { id: 'aws-access-token', pattern: /\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b/ },
  { id: 'github-pat', pattern: /\bghp_[0-9a-zA-Z]{36}\b/ },
  { id: 'github-fine-grained-pat', pattern: /\bgithub_pat_\w{82}\b/ },
  { id: 'github-oauth', pattern: /\bgho_[0-9a-zA-Z]{36}\b/ },
  { id: 'github-app-token', pattern: /\b(?:ghu|ghs)_[0-9a-zA-Z]{36}\b/ },
  { id: 'github-refresh-token', pattern: /\bghr_[0-9a-zA-Z]{36}\b/ },
  { id: 'gitlab-pat', pattern: /\bglpat-[\w-]{20}\b/ },
  { id: 'slack-token', pattern: /\bxox[baprs]-[0-9a-zA-Z-]{10,}\b/ },
  {
    id: 'slack-webhook-url',
    pattern: /hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9+/]{43,56}/,
  },
  { id: 'stripe-access-token', pattern: /\b(?:sk|rk)_(?:live|prod)_[a-zA-Z0-9]{10,99}\b/ },
  { id: 'anthropic-api-key', pattern: /\bsk-ant-(?:api|admin)\d{2}-[\w-]{80,}\b/ },
  {
    id: 'openai-api-key',
    pattern:
      /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}\b|\bsk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20}\b/,
  },
  { id: 'gcp-api-key', pattern: /\bAIza[\w-]{35}\b/ },
  { id: 'sendgrid-api-token', pattern: /\bSG\.[a-zA-Z0-9=_-]{22}\.[a-zA-Z0-9=_-]{43}\b/ },
  { id: 'npm-access-token', pattern: /\bnpm_[a-zA-Z0-9]{36}\b/ },
  { id: 'twilio-api-key', pattern: /\bSK[0-9a-fA-F]{32}\b/ },
  { id: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { id: 'eigenpal-api-key', pattern: /\beig_(?:live|test)_[A-Za-z0-9]{20,}\b/ },
  { id: 'eigenpal-git-token', pattern: /\bepgit\.[A-Za-z0-9_.-]{20,}/ },
  {
    id: 'basic-auth-url',
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]{1,64}:[^\s/@'"{}]{6,}@[^\s/'"]+/i,
  },
  {
    // Gitleaks' generic-api-key: a credential-like name assigned a quoted, random-looking value.
    id: 'generic-api-key',
    pattern:
      /(?:access|auth|api|apikey|client|credential|creds|key|passwd|password|pwd|secret|token)[\w.-]{0,20}["']?\s*(?:=|:|=>|:=)\s*["']([A-Za-z0-9_+/=.~-]{16,})["']/i,
    minEntropy: 3.5,
  },
];

/** Whether a dataset JSON file holds something that looks like a secret (rules without entropy). */
export function datasetTextLooksSecret(text: string): boolean {
  return SECRET_RULES.some((rule) => !rule.minEntropy && rule.pattern.test(text));
}
