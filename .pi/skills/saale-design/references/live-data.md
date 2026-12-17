# Live Data

A view that shows server data re-reads when that data changes. A refresh of the
browser is not part of using the app: a document an agent writes, a chat it
starts, a rename, a delete — each one is on screen when it happens.

A `fetch` in a `useEffect` that runs on mount is a bug on its own. The list it
fills is correct until the first write, and then it lies until the user reloads.

## The Two Sources With A Signal

Most of the app's moving data is one of two things, and each has one event, one
broadcast and one subscription. Use them instead of inventing a poll.

| Shows                                                   | Subscribe                                                                            | Broadcast with                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| Chats: title, pin, delete, a child chat, the row's mark | `useChatsChanged(refresh)`, or `useListRefresh(key)` when a route decides which list | `broadcastChatsChanged()` (`@/lib/chat/session-events`) |
| Files: a folder, a document, a project's folder         | `useFilesChanged(refresh)` (lists pass `{ poll: false }`)                            | `broadcastFilesChanged()` (`@/lib/files/events`)        |

Both subscriptions are the same three signals: the broadcast, the window coming
back, and a poll while the tab is visible. The poll and the focus are what carry
a change no client in this tab made: a watcher, another device, a terminal.

`refresh` has to be stable (`useCallback`), or every render resubscribes.

## Where The Broadcast Goes

At the write, once, after the server has answered:

- The client that made the change: `createChatSession` announces the chat it
  created, `useFileBrowser` announces its rename, delete, folder and file, an
  upload announces its batch, `NewDocumentDialog` announces the document. A view
  that re-reads only itself leaves its neighbours stale.
- The chat stream announces for the agent: `turn_end` (the turn is on disk) and
  `tool_end` through `broadcastFilesChangedAfterTool` (a turn can run for
  minutes, and a folder that waits for the end of it is a folder the user is
  watching go stale).
- A view never broadcasts on render, and never broadcasts its own read.

## A Re-Read Keeps What Is On Screen

Loading state is for a first read. A re-read replaces the rows under the user,
with no blank panel and no spinner over data:

- `useFileBrowser` keeps the listing and sets `refreshing`.
- `useLoad` in `@/components/coder/use-coder-data` treats only the first read of
  a URL as loading.

A list that blanks itself every twenty seconds to look again reads as a flicker,
so a file list passes `poll: false` and takes the broadcast and the focus.

## A View Of Both

A page with a folder and a list of chats subscribes to both signals. The
documents rail (`src/components/coder/project-docs-rail.tsx`) is the reference:
`useFilesChanged` for the folder, the shared chat list (`useChatSessionList`) for the chat rows beside it.

## Guarded

- `__tests__/hooks/use-files-changed.test.tsx`, `__tests__/lib/files/events.test.ts`.
- `e2e/coder-docs.spec.ts` — "shows a document it created without a reload" and
  "shows a chat it started without a reload" assert a row that appears with no
  navigation and no refresh.

A new live view needs the same two: a unit test of the signal, and an e2e step
that writes through the UI and asserts the row the user would look at.
