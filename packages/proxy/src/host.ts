const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Whether the `Host` header names this machine.
 *
 * The defence against DNS rebinding: a hostile page cannot control what it
 * sends here, so a request arriving with somebody else's domain in `Host` is
 * not a request a local tool made.
 */
export function hostIsLocal(host: string | undefined): boolean {
  if (!host) return false;
  const withoutPort = host.replace(/:\d+$/, '');
  return ALLOWED_HOSTS.has(withoutPort.toLowerCase());
}
