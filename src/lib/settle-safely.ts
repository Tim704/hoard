/**
 * Settling runs after the write has committed: whatever it does, the save
 * already happened, so a failure is logged and never turned into `ok: false`.
 */
export async function settleSafely(settle: () => Promise<void>): Promise<void> {
  try {
    await settle();
  } catch (err) {
    console.error('[recommendations] settle failed:', err);
  }
}
