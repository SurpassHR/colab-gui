const SESSION_LIMIT_PATTERNS = [
  /allocation refused/i,
  /too many active sessions/i,
  /precondition failed/i,
  /session limit/i,
  /会话.*(已满|上限)/,
];

export function isSessionLimitError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return SESSION_LIMIT_PATTERNS.some((pattern) => pattern.test(message));
}
