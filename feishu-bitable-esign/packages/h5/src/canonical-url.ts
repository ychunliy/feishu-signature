// Keep the page and credentialed API on the configured production origin.
// Only normalize the www/apex alias; unrelated hosts and local previews stay put.
export function canonicalSigningUrl(href: string, configuredBase: string): string | null {
  if (!configuredBase.trim()) return null
  const current = new URL(href)
  const target = new URL(configuredBase)
  const withoutWww = (hostname: string) => hostname.replace(/^www\./, '')
  const signingPath = target.pathname.replace(/\/+$/, '') + '/h5'
  if (current.protocol !== 'https:' || target.protocol !== 'https:'
      || current.port !== target.port || current.hostname === target.hostname
      || withoutWww(current.hostname) !== withoutWww(target.hostname)
      || (current.pathname !== signingPath && !current.pathname.startsWith(signingPath + '/'))) return null
  current.hostname = target.hostname
  return current.href
}
