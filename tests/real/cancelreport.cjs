// Cancellation evidence for one run: driver events, assistant messages (model,
// text tail), results, control responses; then from the debug log every API
// dispatch, 404, router toast/status, and abort-related lines, with times.
const fs = require('fs')
const [jsonl, debug] = process.argv.slice(2)
for (const l of fs.readFileSync(jsonl, 'utf8').split('\n').filter(Boolean)) {
  let j; try { j = JSON.parse(l) } catch { continue }
  if (j.type === 'driver') console.log(`DRIVER @${j.at}ms ${j.sent ? 'sent: ' + j.sent.slice(0, 70) : 'INTERRUPT ' + j.interrupt + ' (' + j.why + ')'}`)
  else if (j.type === 'control_response') console.log(`  control_response: ${JSON.stringify(j.response).slice(0, 120)}`)
  else if (j.type === 'assistant') {
    const parts = (j.message.content || []).map(c => c.type === 'text' ? `text(${c.text.length}): ${JSON.stringify(c.text.slice(-50))}` : c.type === 'tool_use' ? `tool_use ${c.name}` : c.type)
    console.log(`  assistant ${j.message.model}${j.parent_tool_use_id ? ' [subagent]' : ''}: ${parts.join(' | ')}`)
  } else if (j.type === 'user' && Array.isArray(j.message?.content)) {
    for (const c of j.message.content) if (c.type === 'tool_result') console.log(`  tool_result: ${JSON.stringify(c.content).slice(0, 160)}`)
    for (const c of j.message.content) if (c.type === 'text' && /interrupt/i.test(c.text)) console.log(`  user-note: ${c.text.slice(0, 120)}`)
  } else if (j.type === 'result') console.log(`  RESULT subtype=${j.subtype} is_error=${j.is_error} cost=$${(j.total_cost_usd || 0).toFixed(4)} turns=${j.num_turns} text=${JSON.stringify(String(j.result ?? '').slice(0, 60))}`)
}
const lines = fs.readFileSync(debug, 'utf8').split('\n')
const re = /dispatching to firstParty|API error|automatic-model-router\): |by a hook|abort|interrupt|turn\.complete|Retrying/i
console.log('--- debug')
for (const l of lines) if (re.test(l) && !/settled in|Checking plugin|hooks module/.test(l)) console.log('  ' + l.replace(/^\d{4}-\d\d-\d\dT/, '').slice(0, 210))
