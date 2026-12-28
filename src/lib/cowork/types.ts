/** A Saale account as another participant of a shared project sees them. */
export interface ChatParticipant {
  id: string;
  name: string;
  image: string | null;
}

/** A project member as the settings sheet lists them. */
export interface ProjectMemberSummary extends ChatParticipant {
  username: string | null;
}

/** Who owns a project and who it is shared with. */
export interface ProjectMembers {
  owner: ProjectMemberSummary;
  members: ProjectMemberSummary[];
}

/** The file endpoints' workspace token for a shared project's folder. */
export const PROJECT_FILE_TARGET_PREFIX = "project:";

export function projectFileTarget(projectId: string): string {
  return `${PROJECT_FILE_TARGET_PREFIX}${projectId}`;
}
