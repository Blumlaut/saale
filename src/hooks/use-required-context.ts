import { useContext, type Context } from "react";

/** Read a context that must have a provider, failing loudly when one is missing. */
export function useRequiredContext<T>(context: Context<T | null>, message: string): T {
  const value = useContext(context);
  if (!value) throw new Error(message);
  return value;
}
