/** Per-session routing state, kept by the host across hot reloads. */
export type RouterSession = {
  /** `/route <model>`: forces this model; absent for automatic routing. */
  override?: string
  /** `/route off`: routing paused for this session. */
  paused: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'automatic-model-router': { session: RouterSession }
  }
}
