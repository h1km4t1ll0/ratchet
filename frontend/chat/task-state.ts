import type { BackgroundTask, State } from '../types.js'

export const taskActive = (task: State['task']) => task?.status === 'running' || task?.status === 'stopping'
export const savedPhase = ({ parallelism, completed, phases, staged = 0 }: BackgroundTask) =>
  parallelism === 2 && Number.isInteger(staged) && staged > completed && staged < phases ? staged : 0
export const workingPartner = ({ parallelism, completed, phases, partner = 0, status }: BackgroundTask) =>
  parallelism === 2 && status === 'running' && Number.isInteger(partner) && partner > completed + 1 && partner < phases ? partner : 0
