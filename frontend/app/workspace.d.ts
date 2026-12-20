import type { Context, Message, State, User } from '../types.js'

// Read the current workspace at the point of use. Navigation can replace
// the chat and its messages while a request or a dialog is open.
export interface Workspace extends Context {
  readonly user: User
  readonly state: State
  readonly chatId: string
  readonly messages: Message[]
  readonly page: string
  readonly pending: boolean
  render(page?: string, reset?: boolean, destination?: string): Promise<void>
}

export type Action = (name: string, key?: string, button?: HTMLButtonElement) => Promise<unknown>
export type Commands = Record<string, (key: string, button?: HTMLButtonElement) => unknown>
