import { tr } from '../i18n.js'
import type { Workspace, Commands } from './workspace.js'
import * as access from '../access.js'

export function accountActions(app: Workspace) {
  const { api, dialog, render } = app
  function invite(operation: string, label: string) {
    return dialog(label, access.invite(operation))
  }

  async function revoke(a: 'removeMember' | 'revokeSessions', k: string) {
    if (
      confirm(
        (a === 'removeMember'
          ? `${tr('Revoke access and close all user sessions')} `
          : `${tr('End all user sessions')} `) +
          k +
          '?',
      )
    ) {
      await api(a, { username: k })
      await render()
    }
    return
  }

  const actions: Commands = {
    reveal(_, btn) {
      const el = btn?.closest('.password')?.querySelector('input')
      if (el && btn) {
        el.type = el.type === 'text' ? 'password' : 'text'
        btn.title = btn.ariaLabel =
          el.name === 'token'
            ? el.type === 'text'
              ? tr('Hide key')
              : tr('Show key')
            : el.type === 'text'
              ? tr('Hide password')
              : tr('Show password')
        btn.ariaPressed = String(el.type === 'text')
      }
      return
    },
    async logout() {
      await api('logout')
      location.reload()
      return
    },
    changePass: () => invite('changePass', tr('Change password')),
    createTenant: () => invite('createTenant', tr('Create tenant')),
    addMember: () => invite('addMember', tr('Add member')),
    removeMember: key => revoke('removeMember', key),
    revokeSessions: key => revoke('revokeSessions', key),
    async manageMember(k) {
      const member = (await api('members')).members.find((u) => u.username === k)
      if (!member) return render()
      return dialog(`${tr('Access')} · ` + k, access.manage(member))
    },
  }
  return { actions }
}
