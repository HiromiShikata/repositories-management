import { UminoBotCollaboratorInviteUseCase } from './UminoBotCollaboratorInviteUseCase';
import {
  InviteResult,
  UminoBotCollaboratorRepository,
} from './adapter-interfaces/UminoBotCollaboratorRepository';

const createMockRepository =
  (): jest.Mocked<UminoBotCollaboratorRepository> => ({
    listNonArchivedRepositoryNames: jest.fn<Promise<string[]>, []>(),
    listCollaboratorLogins: jest
      .fn<Promise<string[]>, [string]>()
      .mockResolvedValue([]),
    listPendingInvitationLogins: jest
      .fn<Promise<string[]>, [string]>()
      .mockResolvedValue([]),
    inviteAsWriteCollaborator: jest.fn<Promise<InviteResult>, [string]>(),
    acceptInvitation: jest.fn<Promise<void>, [number]>(),
  });

describe('UminoBotCollaboratorInviteUseCase', () => {
  let consoleLogSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
  });

  test('calls acceptInvitation when repo returns invited result', async () => {
    const repository = createMockRepository();
    repository.listNonArchivedRepositoryNames.mockResolvedValue(['repo-a']);
    repository.inviteAsWriteCollaborator.mockResolvedValue({
      kind: 'invited',
      invitationId: 42,
    });
    repository.acceptInvitation.mockResolvedValue(undefined);

    const useCase = new UminoBotCollaboratorInviteUseCase(
      repository,
      'HiromiShikata',
    );
    await useCase.run();

    expect(repository.acceptInvitation).toHaveBeenCalledWith(42);
    expect(consoleLogSpy).toHaveBeenCalledWith('invited: repo-a');
  });

  test('invites an owner-only repository', async () => {
    const repository = createMockRepository();
    repository.listNonArchivedRepositoryNames.mockResolvedValue([
      'owner-only-repo',
    ]);
    repository.listCollaboratorLogins.mockResolvedValue(['HiromiShikata']);
    repository.listPendingInvitationLogins.mockResolvedValue([]);
    repository.inviteAsWriteCollaborator.mockResolvedValue({
      kind: 'invited',
      invitationId: 42,
    });

    const useCase = new UminoBotCollaboratorInviteUseCase(
      repository,
      'HiromiShikata',
    );
    await useCase.run();

    expect(repository.inviteAsWriteCollaborator).toHaveBeenCalledWith(
      'owner-only-repo',
    );
    expect(repository.acceptInvitation).toHaveBeenCalledWith(42);
    expect(consoleLogSpy).toHaveBeenCalledWith('invited: owner-only-repo');
  });

  test('skips a repository with an extra collaborator before inviting', async () => {
    const repository = createMockRepository();
    repository.listNonArchivedRepositoryNames.mockResolvedValue([
      'shared-repo',
    ]);
    repository.listCollaboratorLogins.mockResolvedValue([
      'HiromiShikata',
      'outside-user',
    ]);

    const useCase = new UminoBotCollaboratorInviteUseCase(
      repository,
      'HiromiShikata',
    );
    await useCase.run();

    expect(repository.inviteAsWriteCollaborator).not.toHaveBeenCalled();
    expect(repository.acceptInvitation).not.toHaveBeenCalled();
    expect(consoleLogSpy).toHaveBeenCalledWith(
      'skipped (shared with other collaborators): shared-repo',
    );
  });

  test('skips a repository with a pending invitation for another account', async () => {
    const repository = createMockRepository();
    repository.listNonArchivedRepositoryNames.mockResolvedValue([
      'pending-shared-repo',
    ]);
    repository.listCollaboratorLogins.mockResolvedValue(['HiromiShikata']);
    repository.listPendingInvitationLogins.mockResolvedValue(['outside-user']);

    const useCase = new UminoBotCollaboratorInviteUseCase(
      repository,
      'HiromiShikata',
    );
    await useCase.run();

    expect(repository.inviteAsWriteCollaborator).not.toHaveBeenCalled();
    expect(repository.acceptInvitation).not.toHaveBeenCalled();
    expect(consoleLogSpy).toHaveBeenCalledWith(
      'skipped (shared with other collaborators): pending-shared-repo',
    );
  });

  test.each([
    {
      description: 'a pending invitation for umino-bot',
      collaborators: ['HiromiShikata'],
      pendingInvitations: ['umino-bot'],
      repoName: 'bot-pending-repo',
    },
    {
      description: 'umino-bot as a collaborator',
      collaborators: ['HiromiShikata', 'umino-bot'],
      pendingInvitations: [],
      repoName: 'bot-collaborator-repo',
    },
  ])(
    '$description is not treated as shared',
    async ({ collaborators, pendingInvitations, repoName }) => {
      const repository = createMockRepository();
      repository.listNonArchivedRepositoryNames.mockResolvedValue([repoName]);
      repository.listCollaboratorLogins.mockResolvedValue(collaborators);
      repository.listPendingInvitationLogins.mockResolvedValue(
        pendingInvitations,
      );
      repository.inviteAsWriteCollaborator.mockResolvedValue({
        kind: 'alreadyCollaborator',
      });

      const useCase = new UminoBotCollaboratorInviteUseCase(
        repository,
        'HiromiShikata',
      );
      await useCase.run();

      expect(repository.inviteAsWriteCollaborator).toHaveBeenCalledWith(
        repoName,
      );
      expect(repository.acceptInvitation).not.toHaveBeenCalled();
      expect(consoleLogSpy).toHaveBeenCalledWith(`skipped: ${repoName}`);
    },
  );

  test('does not call acceptInvitation when repo returns alreadyCollaborator result', async () => {
    const repository = createMockRepository();
    repository.listNonArchivedRepositoryNames.mockResolvedValue(['repo-b']);
    repository.inviteAsWriteCollaborator.mockResolvedValue({
      kind: 'alreadyCollaborator',
    });

    const useCase = new UminoBotCollaboratorInviteUseCase(
      repository,
      'HiromiShikata',
    );
    await useCase.run();

    expect(repository.acceptInvitation).not.toHaveBeenCalled();
  });

  test('does not call inviteAsWriteCollaborator when repository list is empty', async () => {
    const repository = createMockRepository();
    repository.listNonArchivedRepositoryNames.mockResolvedValue([]);

    const useCase = new UminoBotCollaboratorInviteUseCase(
      repository,
      'HiromiShikata',
    );
    await useCase.run();

    expect(repository.inviteAsWriteCollaborator).not.toHaveBeenCalled();
    expect(repository.acceptInvitation).not.toHaveBeenCalled();
  });

  test('handles multiple repos with mixed invited and alreadyCollaborator results', async () => {
    const repository = createMockRepository();
    repository.listNonArchivedRepositoryNames.mockResolvedValue([
      'repo-a',
      'repo-b',
      'repo-c',
    ]);
    repository.inviteAsWriteCollaborator
      .mockResolvedValueOnce({ kind: 'invited', invitationId: 100 })
      .mockResolvedValueOnce({ kind: 'alreadyCollaborator' })
      .mockResolvedValueOnce({ kind: 'invited', invitationId: 200 });
    repository.acceptInvitation.mockResolvedValue(undefined);

    const useCase = new UminoBotCollaboratorInviteUseCase(
      repository,
      'HiromiShikata',
    );
    await useCase.run();

    expect(repository.acceptInvitation).toHaveBeenCalledTimes(2);
    expect(repository.acceptInvitation).toHaveBeenCalledWith(100);
    expect(repository.acceptInvitation).toHaveBeenCalledWith(200);
  });
});
