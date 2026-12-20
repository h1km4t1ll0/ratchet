import type { Actions, Api } from '../types.js'
import { tr } from '../i18n.js'
import { button } from '../controls.js'
import { required, errorMessage } from '../dom.js'
import { week, dayName, timeOfDay, frequency, weeklyDays, toggleDay, offset, upcomingRuns } from './calendar.js'

export function dayPicker() {
  const days = week.map(day => button('cronDay', null, dayName(day, 'short'), day, 'quiet', dayName(day, 'long')))
  return `<div class="week-picks" role="group" aria-label="${tr('Days of the week')}" hidden>${days.join('')}</div>`
}
const rule = (form: HTMLFormElement) => required<HTMLInputElement>('[name=cron]', form)
const clock = (form: HTMLFormElement) => required<HTMLInputElement>('#localTime', form)

function syncTime(form: HTMLFormElement, cron: string) {
  const value = timeOfDay(cron)
  const time = clock(form)
  time.closest('label')!.hidden = !value
  time.required = !!value
  if (value && time.value !== value) time.value = value
  const days = weeklyDays(cron)
  const picker = required('.week-picks', form)
  picker.hidden = !days
  for (const day of picker.querySelectorAll('button')) {
    const active = days?.includes(Number(day.dataset.id)) ?? false
    day.ariaPressed = String(active)
    day.ariaDisabled = String(active && days?.length === 1)
  }
  const presets = [days?.join(',') === '1,2,3,4,5', days?.length === 7, /^0\s+\*\s+\*\s+\*\s+\*$/.test(cron)]
  form.querySelectorAll('.cron-picks button').forEach((b, i) => (b.ariaPressed = String(presets[i])))
}

export function scheduleTime(api: Api, active: (form: HTMLFormElement) => boolean) {
  // A chat card and a dialog can both be on screen. Changing one preview
  // must not suppress the other or leave an old response next to a new rule.
  const pending = new WeakMap<HTMLFormElement, number>()
  function dates(form: HTMLFormElement, delay = 0) {
    clearTimeout(pending.get(form))
    const cron = rule(form).value.trim()
    const shift = form.dataset.offset ?? offset()
    syncTime(form, cron)
    const el = required('#nextDates', form)
    required('#freq', form).textContent = frequency(cron)
    el.textContent = tr('Clarifying time…')
    const timer = setTimeout(async () => {
      const current = () => active(form) && pending.get(form) === timer &&
        rule(form).value.trim() === cron && (form.dataset.offset ?? offset()) === shift
      if (!current()) return
      try {
        const times = await api('cronPreview', { cron, offset: shift })
        if (!current()) return
        const rows = upcomingRuns(times, shift).map(({ instant, day, clock }) => {
          const row = document.createElement('time')
          row.dateTime = instant
          const label = document.createElement('span')
          label.textContent = day
          const value = document.createElement('strong')
          value.textContent = clock
          row.append(label, ' ', value)
          return row
        })
        el.replaceChildren(tr('Upcoming runs'), ...rows)
      } catch (e) {
        if (current()) el.textContent = errorMessage(e)
      }
    }, delay)
    pending.set(form, timer)
  }

  function change(form: HTMLFormElement, target: HTMLInputElement | HTMLTextAreaElement) {
    if (target.name === 'cron') dates(form, 200)
    if (target.id !== 'localTime') return
    if (!target.value) {
      clearTimeout(pending.get(form))
      pending.delete(form)
      required('#nextDates', form).textContent = tr('Choose a run time.')
      required('#freq', form).textContent = tr('Run time')
      return
    }
    const [h, m] = target.value.split(':')
    const input = rule(form)
    input.value = [+m, +h, ...input.value.trim().split(/\s+/).slice(2)].join(' ')
    dates(form, 200)
  }

  function update(form: HTMLFormElement, cron: string) {
    rule(form).value = cron
    required('.dry-run', form).hidden = true
    dates(form)
  }
  const actions: Actions = {
    cronDay: (key, b) => {
      const f = b.form
      if (!f || f.dataset.rejected || b.disabled || b.ariaDisabled === 'true') return
      if (!clock(f).value) {
        clock(f).focus()
        return
      }
      const cron = rule(f).value
      const next = toggleDay(cron, Number(key))
      if (next !== cron) update(f, next)
    },
    cronPreset: (key, b) => {
      const f = b.form
      if (!f || f.dataset.rejected || b.disabled) return
      if (key !== '2' && clock(f).required && !clock(f).value) {
        clock(f).focus()
        return
      }
      const [h, m] = (clock(f).value || '09:00').split(':')
      const next = [`${+m} ${+h} * * 1-5`, `${+m} ${+h} * * *`, '0 * * * *'][+key]
      if (next) update(f, next)
    },
  }
  return { dates, change, actions }
}
