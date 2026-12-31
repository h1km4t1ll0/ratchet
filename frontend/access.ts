import type { User, Member, Members, Stats, State } from './types.js'
import { tr, localized, languageButton, locale } from './i18n.js'
import { h, button, ib, field, submit, item } from './controls.js'
import { icon } from './art.js'
export const roles = localized(() => ({
  admin: tr('Administrator'),
  operator: tr('Operator'),
  viewer: tr('Observer'),
}))
const user = () =>
  field(
    tr('Username'),
    'username',
    '',
    'text',
    `required minlength="2" maxlength="40" pattern="[a-zA-Z0-9_\\-]+" autocomplete="username" placeholder="${tr('Latin characters, e.g., alex')}"`,
  )
const password = (title = tr('Password'), key = 'password', current = false) =>
  `<label>${title}<div class="password"><input type="password" name="${key}" required minlength="12" maxlength="72" autocomplete="${current ? 'current-password' : 'new-password'}" placeholder="${current ? tr('Enter password') : tr('At least 12 characters')}">${ib('reveal', 'eye', tr('Show password'))}</div></label>`
const tenant = (v: string) =>
  field(
    tr('Tenant'),
    'tenant',
    v,
    'text',
    `required maxlength="32" pattern="[a-z0-9_\\-]+" autocomplete="organization" placeholder="${tr('E.g., studio')}"`,
  )
const layout = (title: string, desc: string, body: string) =>
  `<div class="scroll"><div class="page"><h1>${title}</h1><p>${desc}</p>${body}</div></div>`
export function login(setup: boolean) {
  return `<div class="auth-wrap">${languageButton()}<div class="auth-panel">
 <div class="brand"><img src="/ratchet-3d.webp" width="56" height="56" alt="">Ratchet</div>
 <form id="${setup ? 'bootstrap' : 'login'}">
 <h1>${setup ? tr('Create your account') : tr('Sign in to Ratchet')}</h1>
 <p>${setup ? tr('You will become the administrator of this workspace.') : tr('Sign in to your workspace.')}</p>
 ${user()}${password(tr('Password'), 'password', !setup)}
 ${setup ? `<small>${tr('Minimum 12 characters. Maximum 72 bytes.')}</small>` : `<details class="tenant"><summary>${tr('Workspace · default')}</summary>` + tenant('default') + '</details>'}
 <div class="form-error danger" role="alert"></div>
 ${submit(setup ? tr('Create account') : tr('Sign in'))}
 </form></div></div>`
}
export function access(me: User, data: Members) {
  const admin = me.role === 'admin'
  return layout(
    tr('Access'),
    tr('Members of a tenant share history, files, and memory.'),
    `<div class="card">${item('shield', me.username, roles[me.role] + ' · ' + me.tenant, button('logout', 'logout', tr('Log out')))}
 <div class="row">${button('changePass', 'key', tr('Change password'))}
   ${button('personal', 'orbit', tr('Personal suggestions'))}</div></div>
 ${
   !admin
     ? ''
     : `<div class="row"><h2 class="grow">${tr('Team')}</h2>${button('addMember', 'plus', tr('Add'), '', 'primary')}</div>
 ${data.members.map((u) => item('user', u.username, roles[u.role] + ` · ${tr('Sessions')} ` + u.sessions, u.username === me.username ? `<small>${tr('You')}</small>` : ib('manageMember', 'settings', `${tr('Access management')} ` + u.username, u.username))).join('')}
 <h2>${tr('Role permissions')}</h2><p>${tr('Observer views team data and statistics. Operator also chats with the agent and runs read tools. Administrator manages members, recording, settings, and upgrades.')}</p>
 ${me.tenant === 'default' ? button('createTenant', 'plus', tr('Create tenant')) : ''}
 <h2>${tr('Access log')}</h2>${(data.audit || []).map((x) => item('clock', x.actor + ' · ' + (({ login: tr('Sign-in'), logout: tr('Sign out'), locked: tr('Locked for 5 minutes'), loginFailed: tr('Incorrect password'), changeRole: tr('Role change'), revokeSessions: tr('Sessions closed'), bootstrap: tr('Creating administrator'), password: tr('Password change'), createTenant: tr('Creating tenant'), addMember: tr('Adding member'), removeMember: tr('Access revocation') } as Record<string, string>)[x.action] || x.action) + ' ' + x.target, new Date(x.at).toLocaleString(locale))).join('')}`
 }`,
  )
}
export function manage(u: Member) {
  return `<form id="changeRole">
    <input type="hidden" name="username" value="${h(u.username)}">
    <label>${tr('Role')}<select name="role">${Object.entries(roles)
      .map(([v, n]) => `<option value="${v}" ${u.role === v ? 'selected' : ''}>${n}</option>`)
      .join('')}</select></label>
    <p>${tr('Changing the role will close all active sessions. The user will need to sign in again.')}</p>
    ${submit(tr('Change role'))}</form>
    <div class="row">${u.sessions ? button('revokeSessions', 'logout', tr('End sessions'), u.username) : ''}${button('removeMember', 'trash', tr('Revoke access'), u.username)}</div>`
}
export function invite(action: string) {
  if (action === 'changePass')
    return `<form id="password">${password(tr('Current password'), 'current', true) + password(tr('New password'))}<p>${tr('You will need to sign in again on all devices.')}</p>${submit(tr('Change password'))}</form>`
  const create = action === 'createTenant'
  return `<form id="${action}">${create ? tenant('') + `<p>${tr('The first user will get admin rights for the new tenant.')}</p>` : `<label>${tr('Role')}<select name="role"><option value="viewer">${tr('Observer')}</option><option value="operator">${tr('Operator')}</option><option value="admin">${tr('Administrator')}</option></select></label>`}
 ${user() + password(tr('Account password')) + submit(create ? tr('Create tenant') : tr('Add member'))}</form>`
}
export function stats(data: Stats, s: State) {
  const max = Math.max(1, ...data.days.map((d) => d.runs))
  const total = data.days.reduce((n, d) => n + d.runs, 0)
  const cards: [string, number, string][] = [
    [tr('Requests'), data.runs, 'chat'],
    [tr('Responses'), data.replies, 'send'],
    [tr('Tools'), data.tools, 'tool'],
    [tr('Errors'), data.errors, 'log'],
  ]
  return layout(
    tr('Statistics'),
    tr('For saved chats in the current tenant. Days are calculated in UTC.'),
    `<div class="metrics">${cards.map(([label, value, ic]) => `<div><div class="row">${icon(ic, 16)}${label}</div><b>${value}</b></div>`).join('')}</div>
    <div class="card"><div class="row"><h3 class="grow">${tr('Requests over 14 days')}</h3><span class="muted">${tr('Total')} ${total}</span></div>
    <div class="chart">${data.days.map((d) => `<div title="${d.day} · ${d.runs}"><b>${d.runs || ''}</b><span style="height:${2 + Math.round((d.runs / max) * 75)}%"></span><small>${d.day.slice(-2)}</small></div>`).join('')}</div></div>
    <div class="card"><h3>${tr('Tool usage')}</h3>${(data.top || []).map((x) => `<div class="usage"><code>${h(x.tool)}</code><div><span style="width:${Math.round((100 * x.n) / data.tools)}%"></span></div><b>${x.n}</b></div>`).join('') || `<p>${tr('No calls yet.')}</p>`}</div>
    <div class="card"><h3>${tr('Model requests')}</h3>
    ${item('model', tr('Provider calls'), tr('Including subtasks and checks. Operator calls are not counted.'), String(data.usage.count))}
    ${item('clock', tr('Average response time'), null, data.usage.latency == null ? '—' : (data.usage.latency / 1000).toFixed(2) + ` ${tr('s')}`)}
    ${item('bolt', tr('Tokens by provider data'), null, data.usage.tokens?.toLocaleString(locale) || '—')}
    ${item('log', tr('Request errors'), null, String(data.usage.failed))}</div>
    <div class="card"><h3>${tr('Schedule')}</h3>
    ${item('clock', tr('Active tasks'), null, String(s.jobs.filter((j) => !j.paused).length))}
    ${item('pause', tr('Paused'), null, String(s.jobs.filter((j) => j.paused).length))}</div>`,
  )
}
