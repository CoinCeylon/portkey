const defaultPollMs = 5_000;

/** Process one durable job per tick. Wait for that job before scheduling another or shutting down. */
export function startGateRedemptionWorker(processOne: () => Promise<boolean>, onFailure: () => void, pollMs = defaultPollMs) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void>;
  function tick() {
    if (stopped) return;
    inFlight = Promise.resolve().then(processOne).then(() => {}, onFailure).finally(() => {
      if (!stopped) timer = setTimeout(tick, pollMs);
    });
  }
  tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await inFlight;
  };
}
