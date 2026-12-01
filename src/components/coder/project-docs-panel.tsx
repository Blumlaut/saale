"use client";

import { useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { FolderTree } from "lucide-react";
import { FileBrowser } from "@/components/files/file-browser";
import { useFileTab } from "@/components/session/file-tab";
import { SessionPanel, type SessionPanelTab } from "@/components/session/session-panel";
import { fetchJson } from "@/lib/http";
import type { FileEntry, FileListing } from "@/lib/files/types";
import { oneOf, usePersistedState } from "@/hooks/use-persisted-state";

/** The query parameter a documents page carries its open file in. */
const DOC_PARAM = "doc";

/** The folder a path sits in. */
function parentOf(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut > 0 ? path.slice(0, cut) : path;
}

/**
 * A documents chat's panel: the project's files, and the one that is open.
 *
 * There is no checkout to report on, so the tabs a code chat earns — what
 * changed, the branch, the terminal, the ports — have nothing to say here. What
 * a documents chat needs beside it is the folder it is writing into, and the
 * document the user was reading when they started the chat.
 */
export function ProjectDocsPanel({
  rootPath,
  collapsed = false,
  onExpand,
  onCollapse,
}: {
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
  const file = useFileTab({ target: "user", rootPath, initialView: "preview" });
  // The document the chat was started from opens once, and stays closed if the
  // user closes it.
  const opened = useRef<string | null>(null);

  useEffect(() => {
    if (!carried || opened.current === carried) return;
    opened.current = carried;
    let cancelled = false;

    fetchJson<FileListing>(
      `/api/files/list?target=user&path=${encodeURIComponent(parentOf(carried))}`,
    )
      .then((listing) => {
        if (cancelled) return;
        const found = listing.entries.find(
          (entry) => entry.path === `${listing.target.root}/${carried}`,
        );
        if (found) {
          file.open(found);
          setTab("file");
        }
      })
      .catch((err: unknown) => {
        // The folder the document was in is gone, or was never there: the panel
        // still browses the project, which is what it is for.
        console.error(`Failed to open ${carried} beside the chat:`, err);
      });

    return () => {
      cancelled = true;
    };
    // `file` and `setTab` are stable for the life of a panel; the document is
    // the only thing that decides whether this runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carried]);

  const tabs: SessionPanelTab[] = [
    {
      id: "files",
      label: "Files",
      icon: <FolderTree className="h-3.5 w-3.5" />,
      content: (
        <FileBrowser
          target="user"
          rootPath={rootPath}
          dense
          onOpenFile={(entry: FileEntry) => {
            file.open(entry);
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
