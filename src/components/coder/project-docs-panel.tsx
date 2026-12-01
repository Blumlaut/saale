"use client";

import { FolderTree } from "lucide-react";
import { FileBrowser } from "@/components/files/file-browser";
import { useFileTab } from "@/components/session/file-tab";
import { SessionPanel, type SessionPanelTab } from "@/components/session/session-panel";
import { oneOf, usePersistedState } from "@/hooks/use-persisted-state";

/**
 * A documents chat's panel: the project's files, and the one that is open.
 *
 * There is no checkout to report on, so the tabs a code chat earns — what
 * changed, the branch, the terminal, the ports — have nothing to say here. What
 * a documents chat needs beside it is the folder it is writing into.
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
  const [tab, setTab] = usePersistedState("docs:panelTab", "files", {
    validate: oneOf("files", "file"),
  });
  const file = useFileTab({ target: "user", rootPath, initialView: "preview" });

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
          onOpenFile={(entry) => {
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
