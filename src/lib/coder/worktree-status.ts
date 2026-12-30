/**
 * What a `CoderWorktree` row says about its checkout.
 *
 * `removing` is written before the files go. A removal cut short (a container
 * recreated mid-delete, an archive runner restarted) leaves a checkout missing
 * the files that removal deleted, so the next attempt finishes it instead of
 * reading them as work nobody committed.
 */

/** The chat has its checkout and may run in it. */
export const WORKTREE_ACTIVE = "active";

/** A removal started and did not finish; the checkout is half gone. */
export const WORKTREE_REMOVING = "removing";

/** The checkout is gone and so is the branch. */
export const WORKTREE_REMOVED = "removed";
