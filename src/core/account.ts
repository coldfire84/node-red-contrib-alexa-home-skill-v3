/**
 * Reading an account node's settings. Pure.
 */

/**
 * Whether the MQTT Hostname setting names a host. An empty or missing one
 * must not reach the MQTT library, which would connect to localhost.
 */
export function isMqttHost(host: unknown): host is string {
  return typeof host === 'string' && host.trim() !== '';
}
