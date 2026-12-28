"use client";

import { useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { FolderTree } from "lucide-react";
import { FileBrowser } from "@/components/files/file-browser";
import { useFileTab } from "@/components/session/file-tab";
import { SessionPanel, type SessionPanelTab } from "@/components/session/session-panel";
import { fetchJson } from "@/lib/http";
import type { FileEntry, FileListing } from "@/lib/files/types";
import { dirName } from "@/lib/files/paths";
import { DOC_PARAM, documentPath } from "@/lib/coder/doc-path";
import { projectFileTarget } from "@/lib/cowork/types";
import { oneOf, usePersistedState } from "@/hooks/use-persisted-state";

/**
 * A documents chat's panel: the project's files, and the one that is open.
 *
 * There is no checkout to report on, so the tabs a code chat earns — what
 * changed, the branch, the terminal, the ports — have nothing to say here. What
 * a documents chat needs beside it is the folder it is writing into, and the
 * document the user was reading when they started the chat.
 */
export function ProjectDocsPanel({
  projectId,
  rootPath,
  collapsed = false,
  onExpand,
  onCollapse,
}: {
  /** The project whose folder the panel reads, shared or owned. */
  projectId: string;
  /** Workspace-relative folder of the project. */
  rootPath: string;
  collapsed?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
}) {
  const carried = useSearchParams().get(DOC_PARAM);
  const [tab, setTab] = usePersistedState("docs:panelTab", "files", {
    validate: oneOf("files", "file"),
  });
  const target = projectFileTarget(projectId);
  const file = useFileTab({ target, rootPath, initialView: "preview", docLinks: true });
  const openFile = file.open;
  // The document the chat was started from opens once, and stays closed if the
  // user closes it.
  const opened = useRef<string | null>(null);

  useEffect(() => {
    if (!carried || opened.current === carried) return;
    let cancelled = false;

    fetchJson<FileListing>(
      `/api/files/list?target=${encodeURIComponent(target)}&path=${encodeURIComponent(dirName(carried))}`,
    )
      .then((listing) => {
        if (cancelled) return;
        const found = listing.entries.find(
          (entry) => entry.path === documentPath(listing.target.root, carried),
        );
        if (!found) return;
        // Marked once it is open, so a render pass that runs the effect twice
        // opens one tab, and a tab the user closed stays closed.
        opened.current = carried;
        openFile(found);
        setTab("file");
      })
      .catch((err: unknown) => {
        // The folder the document was in is gone, or was never there: the panel
        // still browses the project, which is what it is for.
        console.error(`Failed to open ${carried} beside the chat:`, err);
      });

    return () => {
      cancelled = true;
    };
  }, [carried, openFile, setTab, target]);

  const tabs: SessionPanelTab[] = [
    {
      id: "files",
      label: "Files",
      icon: <FolderTree className="h-3.5 w-3.5" />,
      content: (
        <FileBrowser
          target={target}
          rootPath={rootPath}
          dense
          onOpenFile={(entry: FileEntry) => {
            openFile(entry);
            setTab("file");
          }}
        />
      ),
    },
    ...(file.tab ? [file.tab] : []),
  ];

  return (
    <SessionPanel
      value={file.tab && tab === "file" ? "file" : "files"}
      onValueChange={(id) => {
        // The strip can only name the tabs that exist: a closed file falls back.
        setTab(id === "file" && !file.tab ? "files" : (id as "files" | "file"));
      }}
      tabs={tabs}
      label="documents panel"
      collapsed={collapsed}
      {...(onExpand ? { onExpand } : {})}
      {...(onCollapse ? { onCollapse } : {})}
    />
  );
}
