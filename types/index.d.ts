/** Per-session routing state, kept by the host across hot reloads. */
export type RouterSession = {
  /** `/route <model>`: forces this model; absent for automatic routing. */
  override?: string
  /** `/route off`: routing paused for this session. */
  paused: boolean
  /** Main session: leaning up a tier after a miss (spec §5.5). */
  caution?: { level: 0 | 1; cleanTurns: number }
}

declare module 'claude-code' {
  interface PluginState {
    'automatic-model-router': { session: RouterSession }
  }
}
