/** Copy the fields the body actually carries, so a PATCH leaves the rest alone. */
export function definedFields(
  body: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const updateData: Record<string, unknown> = {};
  for (const key of keys) {
    if (body[key] !== undefined) updateData[key] = body[key];
  }
  return updateData;
}
