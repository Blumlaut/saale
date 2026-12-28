"use client";

export interface TypingUser {
  id: string;
  name: string;
}

/** "<Name> is typing...", "<A> and <B> are typing...", and a count beyond two. */
export function typingLabel(names: readonly string[]): string {
  if (names.length === 0) return "";
  const [first, second] = names;
  if (names.length === 1) return `${first} is typing...`;
  if (names.length === 2) return `${first} and ${second} are typing...`;
  return `${first} and ${names.length - 1} others are typing...`;
}

/** The line above the composer for people who are typing in this chat. */
export function TypingIndicator({ users }: { users: readonly TypingUser[] }) {
  if (users.length === 0) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="text-muted-foreground truncate px-4 py-1 text-[11px] md:px-6"
    >
      {typingLabel(users.map((user) => user.name))}
    </div>
  );
}
