export type PreferencesSyncCallback = (syncedToDevice: boolean) => void;

export interface PreferencesSyncScheduler<T> {
  schedule: (
    value: T,
    targetHost?: string | null,
    onSyncResult?: PreferencesSyncCallback
  ) => void;
  cancel: () => void;
}

export function createPreferencesSyncScheduler<T>(
  pushFn: (value: T, targetHost?: string | null) => Promise<boolean>,
  delayMs = 250
): PreferencesSyncScheduler<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;

  const cancel = () => {
    seq += 1;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (
    value: T,
    targetHost?: string | null,
    onSyncResult?: PreferencesSyncCallback
  ) => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const callSeq = ++seq;
    timer = setTimeout(() => {
      timer = null;
      Promise.resolve()
        .then(() => pushFn(value, targetHost))
        .then(
          ok => {
            if (callSeq === seq) {
              onSyncResult?.(Boolean(ok));
            }
          },
          () => {
            if (callSeq === seq) {
              onSyncResult?.(false);
            }
          }
        );
    }, delayMs);
  };

  return { schedule, cancel };
}
