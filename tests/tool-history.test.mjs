import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { canContinueReply } from '../src/services/chat/reply.ts'

// Run the production request assembler directly against TS sources, without browser state.
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === '../memory.js') return { shortCircuit: true, url: 'data:text/javascript,export const useMemory = {}' }
    return next(id.startsWith('.') ? id.replace(/\.js$/, '.ts') : id, context)
  },
})
const { buildMemoryAwareRequest } = await import('../src/services/chat/context.ts')
hooks.deregister()

const user = (id, content) => ({ id, role: 'user', content, files: [] })
const text = text => ({ type: 'text', text })
const page = (id, status = 'done', stopReason = 'end_turn') => [
  user(id, '阅读网页 ' + id),
  { role: 'assistant', status, stopReason, blocks: [
    { type: 'server_tool_use', kind: 'read_link', name: 'deepseek_read_url', id, input: { url: 'https://example.invalid/' + id } },
    { type: 'web_fetch_tool_result', kind: 'read_link', tool_use_id: id,
      content: { type: 'web_fetch_result' }, signature: 'page-signature-' + id },
    text('历史回答 ' + id),
  ] },
]
const prefix = { role: 'assistant', prefix: true, status: 'done', stopReason: 'max_tokens',
  blocks: [{ type: 'thinking', thinking: '本轮思考', signature: 'current-signature' }, text('尚未写完')] }

function request(history, { toolHistory = false, continuation, thinking = true, question = '接着讲这篇网页', excluded = [] } = {}) {
  const body = buildMemoryAwareRequest('system', history, user('current', question), continuation,
    thinking, undefined, { contextExcluded: excluded }, 'standard', '', '',
    { toolHistory, previous: () => '', current: '' })
  return JSON.parse(JSON.stringify(body)).messages
}

test('disabled history keeps dialogue and the current signed continuation only', () => {
  const history = page('old')
  const before = structuredClone(history)
  assert.equal(canContinueReply(prefix), true)
  const messages = request(history, { continuation: prefix })
  assert.deepEqual(messages, [
    { role: 'user', content: '阅读网页 old' },
    { role: 'assistant', content: [text('历史回答 old')] },
    { role: 'user', content: '接着讲这篇网页' },
    { role: 'assistant', content: prefix.blocks },
  ])
  assert.deepEqual(history, before)
  assert.deepEqual(request(history, { continuation: prefix, thinking: false }).at(-1).content, [prefix.blocks[1]])
  assert.equal(canContinueReply({ ...prefix, blocks: history[1].blocks }), false)
})

for (const [status, reason] of [['done', 'end_turn'], ['stopped', undefined], ['done', 'max_tokens'], ['done', 'tool_use']]) {
  test('disabled history filters ' + status + '/' + reason + ' with or without continuation', () => {
    const history = page('old', status, reason)
    for (const continuation of [undefined, prefix]) {
      assert.deepEqual(request(history, { continuation })[1].content, [text('历史回答 old')])
    }
  })
}

test('enabled follow-up retains the selected signed page and respects exclusions', () => {
  const history = [...page('first'), ...page('last')]
  for (const continuation of [undefined, prefix]) {
    const options = { toolHistory: true, continuation }
    const messages = request(history, options)
    assert.deepEqual(messages[1].content, [text('历史回答 first')])
    assert.deepEqual(messages[3].content, history[3].blocks)
    const excluded = request(history, { ...options, excluded: ['last'] })
    assert.deepEqual(excluded[1].content, history[1].blocks)
    assert.doesNotMatch(JSON.stringify(excluded), /last/)
    assert.doesNotMatch(JSON.stringify(request(history, { ...options, question: '新话题' })), /page-signature/)
  }
  history[3].blocks[1].signature = ' '
  assert.deepEqual(request(history, { toolHistory: true })[3].content, [text('历史回答 last')])
})
