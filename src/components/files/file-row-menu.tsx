"use client";

import {
  ArrowRightLeft,
  CheckSquare,
  Download,
  FileText,
  Pencil,
  Square,
  Trash2,
} from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { FileEntry } from "@/lib/files/types";

/** What changes where an entry lives. */
export interface FileManageActions {
  rename: (entry: FileEntry) => void;
  move: (entry: FileEntry) => void;
  remove: (entry: FileEntry) => void;
  /** The workspace reports whether it allows these; a read-only target hides them. */
  canRename: boolean;
  canRemove: boolean;
}

/** What a row's menu can do to an entry. */
export interface FileRowActions extends FileManageActions {
  openFile: (entry: FileEntry) => void;
  download: (entry: FileEntry) => void;
  toggleSelect: (entry: FileEntry) => void;
  selected: boolean;
}

/**
 * The items that manage an entry, wherever a list shows one.
 *
 * The file browser puts them under the things it can show; a rail that lists
 * files for their own sake offers only these, so both are one definition.
 */
export function FileManageMenuItems({
  entry,
  actions,
}: {
  entry: FileEntry;
  actions: FileManageActions;
}) {
  return (
    <>
      {actions.canRename && (
        <>
          <DropdownMenuItem onClick={() => actions.rename(entry)}>
            <Pencil className="mr-2 h-3.5 w-3.5" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => actions.move(entry)}>
            <ArrowRightLeft className="mr-2 h-3.5 w-3.5" />
            Move to…
          </DropdownMenuItem>
        </>
      )}
      {actions.canRemove && (
        <DropdownMenuItem variant="destructive" onClick={() => actions.remove(entry)}>
          <Trash2 className="mr-2 h-3.5 w-3.5" />
          Delete
        </DropdownMenuItem>
      )}
    </>
  );
}

/**
 * One row's menu items.
 *
 * Defined once because the same menu answers both the row's button and a right
 * click on the row; the two differ in the popup that draws them, not in what
 * they offer.
 */
export function FileRowMenuItems({
  entry,
  actions,
}: {
  entry: FileEntry;
  actions: FileRowActions;
}) {
  return (
    <>
      {entry.kind === "file" && (
        <DropdownMenuItem onClick={() => actions.openFile(entry)}>
          <FileText className="mr-2 h-3.5 w-3.5" />
          Open
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => actions.toggleSelect(entry)}>
        {actions.selected ? (
          <Square className="mr-2 h-3.5 w-3.5" />
        ) : (
          <CheckSquare className="mr-2 h-3.5 w-3.5" />
        )}
        {actions.selected ? "Deselect" : "Select"}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => actions.download(entry)}>
        <Download className="mr-2 h-3.5 w-3.5" />
        {entry.kind === "file" ? "Download" : "Download as zip"}
      </DropdownMenuItem>
      <FileManageMenuItems entry={entry} actions={actions} />
    </>
  );
}
