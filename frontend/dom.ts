// Use for elements that are part of the current template.
export function required<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const node = root.querySelector<T>(selector)
  if (!node) throw Error('Missing element ' + selector)
  return node
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
