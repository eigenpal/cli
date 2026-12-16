import { describe, expect, test } from 'bun:test';
import { API_PREFIX, apiPath, resolveRequestUrl } from './api-paths';
import { automationUrl, setStudioOrganization, studioUrl } from './studio-url';

describe('apiPath', () => {
  test('prefixes bare suffixes with /v1', () => {
    expect(API_PREFIX).toBe('/v1');
    expect(apiPath('/runs')).toBe('/v1/runs');
    expect(apiPath('runs')).toBe('/v1/runs');
    expect(apiPath('/auth/check')).toBe('/v1/auth/check');
  });

  test('keeps already-canonical /v1 paths', () => {
    expect(apiPath('/v1/runs')).toBe('/v1/runs');
    expect(apiPath('/v1')).toBe('/v1');
  });

  test('projects legacy /api/v1 paths to canonical /v1', () => {
    expect(apiPath('/api/v1/runs')).toBe('/v1/runs');
    expect(apiPath('/api/v1/files/file_1/content')).toBe('/v1/files/file_1/content');
    expect(apiPath('/api/v1')).toBe('/v1');
  });
});

describe('resolveRequestUrl', () => {
  const importPath = '/v1/automations/wf_abcxxxxxxxxxxxxxxxxxx/dataset/import';
  const legacyImportPath = '/api/v1/automations/wf_abcxxxxxxxxxxxxxxxxxx/dataset/import';

  test('origin-only base uses canonical /v1 (server rewrites to /api/v1)', () => {
    expect(resolveRequestUrl('https://studio.eigenpal.com', importPath)).toBe(
      'https://studio.eigenpal.com/v1/automations/wf_abcxxxxxxxxxxxxxxxxxx/dataset/import'
    );
    expect(resolveRequestUrl('http://localhost:3000', legacyImportPath)).toBe(
      'http://localhost:3000/v1/automations/wf_abcxxxxxxxxxxxxxxxxxx/dataset/import'
    );
  });

  test('/api base joins without duplicating the prefix', () => {
    expect(resolveRequestUrl('http://localhost:3000/api', importPath)).toBe(
      'http://localhost:3000/api/v1/automations/wf_abcxxxxxxxxxxxxxxxxxx/dataset/import'
    );
  });

  test('/api/v1 base does not double the /v1 segment', () => {
    expect(resolveRequestUrl('https://studio.eigenpal.com/api/v1', importPath)).toBe(
      'https://studio.eigenpal.com/api/v1/automations/wf_abcxxxxxxxxxxxxxxxxxx/dataset/import'
    );
    expect(resolveRequestUrl('https://studio.eigenpal.com/api/v1/', legacyImportPath)).toBe(
      'https://studio.eigenpal.com/api/v1/automations/wf_abcxxxxxxxxxxxxxxxxxx/dataset/import'
    );
  });

  test('dashboard /api/* routes stay origin-rooted when base carries /api', () => {
    expect(
      resolveRequestUrl('http://localhost:3000/api/v1', '/api/workflows/wf_abcxxxxxxxxxxxxxxxxxx')
    ).toBe('http://localhost:3000/api/workflows/wf_abcxxxxxxxxxxxxxxxxxx');
  });

  test('the EigenPal API host serves /v1 only, so Studio routes go to the Studio origin', () => {
    expect(resolveRequestUrl('https://api.eigenpal.com', '/v1/runs')).toBe(
      'https://api.eigenpal.com/v1/runs'
    );
    expect(resolveRequestUrl('https://api.eigenpal.com', '/api/workflow-drafts?reuse=1')).toBe(
      'https://studio.eigenpal.com/api/workflow-drafts?reuse=1'
    );
    expect(resolveRequestUrl('https://sapi.eigenpal.com/v1', '/api/workflows')).toBe(
      'https://staging.eigenpal.com/api/workflows'
    );
    expect(studioUrl('https://api.eigenpal.com', 'acme', '/runs')).toBe(
      'https://studio.eigenpal.com/acme/runs'
    );
  });

  test('a page of the signed-in installation names its organization, before the hash', () => {
    setStudioOrganization('https://api.eigenpal.com', 'org_1');
    try {
      expect(studioUrl('https://api.eigenpal.com', 'acme', '/runs?selected=exec_1')).toBe(
        'https://studio.eigenpal.com/acme/runs?selected=exec_1&org=org_1'
      );
      expect(studioUrl('https://api.eigenpal.com', 'acme', '/settings#releases')).toBe(
        'https://studio.eigenpal.com/acme/settings?org=org_1#releases'
      );
      expect(studioUrl('https://api.eigenpal.com', 'acme', '')).toBe(
        'https://studio.eigenpal.com/acme?org=org_1'
      );
      // Another installation (a promotion environment) is not this organization.
      expect(studioUrl('https://eigenpal.example.com', 'acme', '/runs')).toBe(
        'https://eigenpal.example.com/acme/runs'
      );
    } finally {
      setStudioOrganization(null);
    }
  });

  test("an automation's page is under its project, by name, for workflows and agents alike", () => {
    expect(automationUrl('https://api.eigenpal.com', 'acme', 'triage')).toBe(
      'https://studio.eigenpal.com/acme/automations/triage'
    );
    expect(
      automationUrl('https://api.eigenpal.com', 'acme', 'triage', '/evals/experiments/exp_1')
    ).toBe('https://studio.eigenpal.com/acme/automations/triage/evals/experiments/exp_1');
    // A name is a name in one project: without the project there is no page to link.
    expect(automationUrl('https://api.eigenpal.com', null, 'triage')).toBeNull();
  });

  test('absolute URLs pass through unchanged', () => {
    expect(
      resolveRequestUrl('http://localhost:3000', 'https://storage.example.com/upload?sig=abc')
    ).toBe('https://storage.example.com/upload?sig=abc');
  });
});
