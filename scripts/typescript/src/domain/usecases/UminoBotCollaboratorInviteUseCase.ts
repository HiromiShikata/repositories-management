import { UminoBotCollaboratorRepository } from './adapter-interfaces/UminoBotCollaboratorRepository';

export class UminoBotCollaboratorInviteUseCase {
  constructor(
    private readonly repository: UminoBotCollaboratorRepository,
    private readonly owner: string,
  ) {}

  async run(): Promise<void> {
    const repoNames = await this.repository.listNonArchivedRepositoryNames();
    for (const repoName of repoNames) {
      const collaboratorLogins =
        await this.repository.listCollaboratorLogins(repoName);
      const pendingInvitationLogins =
        await this.repository.listPendingInvitationLogins(repoName);
      const allowedLogins = [this.owner, 'umino-bot'].map((login) =>
        login.toLowerCase(),
      );
      const otherLogins = [
        ...collaboratorLogins,
        ...pendingInvitationLogins,
      ].filter((login) => !allowedLogins.includes(login.toLowerCase()));
      if (otherLogins.length > 0) {
        console.log(`skipped (shared with other collaborators): ${repoName}`);
        continue;
      }

      const result = await this.repository.inviteAsWriteCollaborator(repoName);
      if (result.kind === 'invited') {
        await this.repository.acceptInvitation(result.invitationId);
        console.log(`invited: ${repoName}`);
      } else {
        console.log(`skipped: ${repoName}`);
      }
    }
  }
}
