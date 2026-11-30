"use client";

import { ForceDeleteDialog } from "@/components/shared/force-delete-dialog";

/**
 * The confirmation for removing a chat's subagents.
 *
 * Both ways in ask the same question: the child's own row menu removes one, and
 * the parent's menu removes the lot, so the words live here once.
 */
export function SubagentDeleteDialog({
  count,
  open,
  onOpenChange,
  onDelete,
}: {
  /** How many child chats are going. */
  count: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs the delete. Throw to keep the box open with the reason shown. */
  onDelete: () => Promise<void>;
}) {
  const one = count === 1;

  return (
    <ForceDeleteDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${count} ${one ? "subagent" : "subagents"}?`}
      description={
        <>
          This removes {one ? "the subagent chat" : `the ${count} subagent chats`}, along with{" "}
          {one ? "its" : "their"} messages and attachments. This cannot be undone.
        </>
      }
      discard={one ? "this subagent's work" : "these subagents' work"}
      onDelete={() => onDelete()}
    />
  );
}
