/**
 * What a project is for.
 *
 * A code project works in a checkout: branches, pull requests, a terminal. A
 * documents project is a folder of files its chats read and write together.
 * Everything else about a project is the same, so this is a column rather than
 * a second table.
 *
 * No database import here: the create dialog and the project list are client
 * components and read the same vocabulary.
 */

export const PROJECT_KINDS = ["code", "docs"] as const;

export type ProjectKind = (typeof PROJECT_KINDS)[number];

/** A project from before the column existed is a code project. */
export function normalizeProjectKind(value: unknown): ProjectKind {
  return value === "docs" ? "docs" : "code";
}

/** Whether a project holds documents rather than a checkout. */
export function isDocumentsProject(value: unknown): boolean {
  return normalizeProjectKind(value) === "docs";
}

/** How the kind is named in a list row or a create dialog. */
export function projectKindLabel(kind: ProjectKind): string {
  return kind === "docs" ? "Documents" : "Code";
}
