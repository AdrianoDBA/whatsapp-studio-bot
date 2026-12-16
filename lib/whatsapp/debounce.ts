const pendingTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; seq: number }>();
const inFlightKeys = new Set<string>();
const queuedAfterFlight = new Map<string, { delayMs: number; task: () => void | Promise<void> }>();

export function getWhatsAppDebounceMs(): number {
  const raw = Number(process.env.WHATSAPP_DEBOUNCE_MS ?? "1000");
  if (!Number.isFinite(raw) || raw < 0) return 1000;
  return Math.min(raw, 15_000);
}

/**
 * Coalesces rapid bursts of consecutive messages from the same contact
 * (e.g. "Oi" -> "Tudo bem?" -> "Quanto custa?") into a single sequential AI run.
 * Guarantees at most one active execution per `key` at a time: if new messages
 * arrive while an execution is still running, they are coalesced into a single
 * follow-up run immediately after the current one finishes.
 */
export function agendarRespostaComDebounce(
  key: string,
  delayMs: number,
  task: () => void | Promise<void>,
): void {
  const existing = pendingTimers.get(key);
  if (existing) {
    clearTimeout(existing.timer);
    pendingTimers.delete(key);
  }

  const effectiveDelay = Math.max(0, delayMs);

  if (inFlightKeys.has(key)) {
    queuedAfterFlight.set(key, { delayMs: effectiveDelay, task });
    return;
  }

  const nextSeq = (existing?.seq ?? 0) + 1;

  const timer = setTimeout(() => {
    const current = pendingTimers.get(key);
    if (!current || current.seq !== nextSeq) return;
    pendingTimers.delete(key);

    inFlightKeys.add(key);
    Promise.resolve(task())
      .catch(() => {
        // Background errors are handled/logged inside `task`.
      })
      .finally(() => {
        inFlightKeys.delete(key);
        const queued = queuedAfterFlight.get(key);
        if (queued) {
          queuedAfterFlight.delete(key);
          agendarRespostaComDebounce(key, Math.min(queued.delayMs, 400), queued.task);
        }
      });
  }, effectiveDelay);

  pendingTimers.set(key, { timer, seq: nextSeq });
}

/**
 * Cancels any pending debounced AI reply or queued follow-up run for `key`
 * (for example, when the workspace owner manually takes over the conversation
 * on WhatsApp or when an automated bot/loop is detected).
 */
export function cancelarDebounceWhatsApp(key: string): boolean {
  const existing = pendingTimers.get(key);
  if (existing) {
    clearTimeout(existing.timer);
    pendingTimers.delete(key);
  }
  const hadQueued = queuedAfterFlight.delete(key);
  return Boolean(existing || hadQueued);
}

export function clearWhatsAppDebounceForTests(): void {
  for (const entry of pendingTimers.values()) {
    clearTimeout(entry.timer);
  }
  pendingTimers.clear();
  inFlightKeys.clear();
  queuedAfterFlight.clear();
}
