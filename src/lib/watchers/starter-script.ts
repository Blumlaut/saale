/**
 * The script the automation dialog starts a new one from.
 *
 * It runs in the same sandbox a tick does, so it has to match what the tools
 * resolve to: `tools.mail_list()` answers with `{ emails }`, and a message's
 * `id` is the field every message carries.
 */
export const STARTER_SCRIPT = `const seen = load('seen') ?? [];
const { emails } = await tools.mail_list({ limit: 20 });

const fresh = emails.filter((m) => !seen.includes(m.id));
store('seen', [...seen, ...fresh.map((m) => m.id)].slice(-200));

// Returning nothing means "no news". nobody is woken.
if (fresh.length === 0) return undefined;
return { count: fresh.length, subjects: fresh.map((m) => m.subject) };`;
