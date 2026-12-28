const sensitiveKey =
  /^(authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|token|cookie|set-cookie)$/i;

export function redactText(text: string, secrets: ReadonlySet<string> = new Set()): string {
  for (const key of secrets) if (key.length >= 8) text = text.replaceAll(key, '[redacted]');
  return text
    .replace(/((?:api[_-]?key|password|secret|access[_-]?token|authorization)\\?"\s*:\s*\\?")[^"\\\r\n]+/gi, '$1[redacted]')
    .replace(/\b(Bearer|Basic)\s+[^\s"'\\,;]+/gi, '$1 [redacted]')
    .replace(
      /(\b(?:[\w-]*_)?(?:authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|cookie|token)["']?\s*[:=]\s*["']?)[^"'\r\n\\,;]+/gi,
      '$1[redacted]',
    )
    .replace(/\b(?:sk-|ghp_|github_pat_|AKIA)[a-z0-9_-]{8,}/gi, '[redacted]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@');
}

// Preserve event shape for replay. Do not apply this to live tool execution.
export function redact<T>(value: T, secrets?: ReadonlySet<string>): T {
  if (typeof value === 'string') return redactText(value, secrets) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => redact(v, secrets)) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, v]) => [key, sensitiveKey.test(key) ? '[redacted]' : redact(v, secrets)]),
    ) as T;
  return value;
}
