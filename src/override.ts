// Parses the `/route` slash command's arguments. Pure module.

import { isWellFormedModel } from './config'

export type RouteCommand =
  | { kind: 'set'; model: string }
  | { kind: 'auto' }
  | { kind: 'off' }
  | { kind: 'on' }
  | { kind: 'status' }
  | { kind: 'history'; count: number }
  | { kind: 'stats'; baseline?: string }
  | { kind: 'clear-history' }
  | { kind: 'explain'; text: string; forceJudge: boolean }
  | { kind: 'help' }
  | { kind: 'error'; message: string }

export const ROUTE_HELP = [
  '/route status                current mode, override and config',
  '/route <model>               force a model for this session (haiku, sonnet, opus, or a full Claude id)',
  '/route auto                  back to automatic routing',
  '/route off | on              pause or resume routing for this session',
  '/route explain [--judge] <task>   show how a task would be routed (--judge also asks the small model)',
  '/route history [n]           last n routing decisions in this project (default 15)',
  '/route stats [model]         spend estimate from the history, compared with running it all on [model] (default: the session model)',
  '/route clear-history         forget this project\'s stored history',
].join('\n')

export function parseRouteArgs(args: string): RouteCommand {
  const trimmed = (args ?? '').trim()
  const parts = trimmed.split(/\s+/).filter(Boolean)
  const [head = 'status', arg] = parts
  const cmd = head.toLowerCase()
  switch (cmd) {
    case 'status': return { kind: 'status' }
    case 'auto': return { kind: 'auto' }
    case 'off': return { kind: 'off' }
    case 'on': return { kind: 'on' }
    case 'help': return { kind: 'help' }
    case 'clear-history': return { kind: 'clear-history' }
    case 'history': {
      const n = arg === undefined ? 15 : Number(arg)
      if (!Number.isInteger(n) || n < 1 || n > 200) return { kind: 'error', message: 'history count must be 1-200' }
      return { kind: 'history', count: n }
    }
    case 'stats': {
      if (parts.length > 2) return { kind: 'error', message: 'stats takes at most one model name' }
      if (arg === undefined) return { kind: 'stats' }
      if (!isWellFormedModel(arg)) {
        return { kind: 'error', message: `"${String(arg).slice(0, 40)}" is not a Claude model name (use haiku, sonnet, opus, or a full id containing "claude")` }
      }
      return { kind: 'stats', baseline: arg }
    }
    case 'explain': {
      let rest = trimmed.slice(head.length).trim()
      const forceJudge = /^--judge\b/.test(rest)
      if (forceJudge) rest = rest.slice('--judge'.length).trim()
      if (!rest) return { kind: 'error', message: 'explain needs a task description' }
      return { kind: 'explain', text: rest, forceJudge }
    }
    default:
      if (parts.length === 1 && isWellFormedModel(head)) return { kind: 'set', model: head }
      if (parts.length === 1) {
        return { kind: 'error', message: `"${head.slice(0, 40)}" is not a Claude model name (use haiku, sonnet, opus, or a full id containing "claude")` }
      }
      return { kind: 'error', message: `unknown argument "${head.slice(0, 40)}"` }
  }
}
