import type { BackgroundTask, State } from '../types.js'

export const taskActive = (task: State['task']) => task?.status === 'running' || task?.status === 'stopping'
export const savedPhase = ({ parallelism, completed, phases, staged = 0 }: BackgroundTask) =>
  parallelism === 2 && Number.isInteger(staged) && staged > completed && staged < phases ? staged : 0
export function workingPartner(task: BackgroundTask) {
  const { parallelism, completed, phases, partner = 0, status } = task
  return parallelism === 2 && status === 'running' && !savedPhase(task) && Number.isInteger(partner) &&
    partner > completed + 1 && partner < phases ? partner : 0
}

// A transient read failure belongs to this snapshot, never to a run ID
// that could reappear on a fresh page or in another workspace.
export const offline = new WeakSet<BackgroundTask>()
