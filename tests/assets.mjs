// The compiler, catalog audit, Chromium coverage report and isolated
// browser fixture must agree on every public path, including subfolders.
import { readdirSync } from 'node:fs'

function sources(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules') return []
    const name = prefix + entry.name
    if (entry.isDirectory()) return sources(new URL(entry.name + '/', directory), name + '/')
    return entry.isFile() && name.endsWith('.ts') && !name.endsWith('.d.ts') ? [name] : []
  })
}

export const modules = sources(new URL('../frontend/', import.meta.url)).sort()
export const compiled = name => name.replace(/\.ts$/, '.js')

// Only static assets. No absolute filesystem paths, escaped separators
// or arbitrary nested requests are allowed through the Playwright route.
export function staticPath(path) {
  if (path === '/') return '/index.html'
  if (/^\/(?:[\w-]+\/)*[\w-]+\.(?:html|js|css|svg|webp)$/.test(path) || /^\/locales\/[a-z]{2}\.json$/.test(path))
    return path
}
