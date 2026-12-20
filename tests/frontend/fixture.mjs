import { feed } from '../../web/chat/feed.js'

export const proof = 'abcdef01'.repeat(8)
export const state = { config: { provider: 'offline', tools: 'list' }, jobs: [], history: [] }
export const render = (messages, admin = true) => feed(state, messages, false, admin, 'chat')
export const tool = { kind: 'tool', token: 't', title: 'uppercase', script: '<script>', example: '</textarea>', sample: 'A' }
export const plan = value => ({ role: 'plan', content: JSON.stringify(value) })
