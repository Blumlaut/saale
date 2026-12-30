/** Add a listener to a set and return the callback that removes it. */
export function addListener<T>(set: Set<T>, listener: T): () => void {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}
