import { describe, expect, test } from 'bun:test';
import { chooseProject, remoteRepositoryPath, type LinkableProject } from './link';

const project = (slug: string, patch: Partial<LinkableProject> = {}): LinkableProject => ({
  id: `prj_${slug}`,
  slug,
  provider: 'github',
  repository: `bank/${slug}`,
  rootDirectory: '',
  ...patch,
});

describe('remoteRepositoryPath', () => {
  test('reads HTTPS and SSH remotes alike', () => {
    expect(remoteRepositoryPath('git@github.com:Bank/Retail.git')).toBe('bank/retail');
    expect(remoteRepositoryPath('https://github.com/bank/retail')).toBe('bank/retail');
    expect(remoteRepositoryPath('ssh://git@gitlab.bank.example/retail/cards/intake.git')).toBe(
      'retail/cards/intake'
    );
    expect(remoteRepositoryPath('not a remote')).toBeNull();
  });
});

describe('chooseProject', () => {
  const projects = [project('retail'), project('treasury')];

  test('the same owner/name on another host is not the project', () => {
    const onGitlab = [
      project('retail', { repositoryUrl: 'https://gitlab.bank.example/bank/retail.git' }),
    ];
    expect(
      chooseProject(onGitlab, { origin: 'git@github.com:bank/retail.git', relativeRoot: '' })
    ).toMatchObject({ error: expect.any(String) });
    expect(
      chooseProject(onGitlab, {
        origin: 'git@gitlab.bank.example:bank/retail.git',
        relativeRoot: '',
      })
    ).toEqual({ project: onGitlab[0]! });
  });

  test('finds the imported project from the origin, in either remote form', () => {
    for (const origin of ['git@github.com:bank/retail.git', 'https://github.com/Bank/Retail'])
      expect(chooseProject(projects, { origin, relativeRoot: '' })).toEqual({
        project: projects[0]!,
      });
  });

  test('a clone of an EigenPal Git project links to that project', () => {
    // `eigenpal init` sets origin to `<git host>/projects/<project id>.git`; the id is case-sensitive.
    const own = project('intake', {
      id: 'prj_KDPsQ4qAWfkc',
      provider: 'eigenpal',
      repository: 'prj_KDPsQ4qAWfkc',
    });
    const decision = chooseProject([...projects, own], {
      origin: 'http://localhost:4010/projects/prj_KDPsQ4qAWfkc.git',
      relativeRoot: '',
    });
    expect(decision).toEqual({ project: own });
  });

  test('an unknown origin is not silently linked to a project', () => {
    const decision = chooseProject(projects, {
      origin: 'https://github.com/bank/unknown.git',
      relativeRoot: '',
    });
    expect('error' in decision && decision.error).toContain('eigenpal projects create');
  });

  test('a monorepo picks the project rooted where the clone is', () => {
    const mono = [
      project('cards', { repository: 'bank/mono', rootDirectory: 'cards' }),
      project('loans', { repository: 'bank/mono', rootDirectory: 'loans' }),
    ];
    const origin = 'https://github.com/bank/mono.git';
    expect(chooseProject(mono, { origin, relativeRoot: 'loans' })).toEqual({
      project: mono[1]!,
    });
    const atRoot = chooseProject(mono, { origin, relativeRoot: '' });
    expect('error' in atRoot && atRoot.candidates.map((p) => p.slug)).toEqual(['cards', 'loans']);
  });

  test('a slug wins over the origin', () => {
    expect(chooseProject(projects, { origin: null, relativeRoot: '' }, 'treasury')).toEqual({
      project: projects[1]!,
    });
  });
});
