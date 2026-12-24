/** Starts a repeating timer; the result stops it. */
export type Interval = (ms: number, callback: () => void) => () => void;

export const pageInterval: Interval = (ms, callback) => {
  const timer = setInterval(callback, ms);
  return () => clearInterval(timer);
};

/**
 * An interval that keeps its pace in a hidden page. Chromium lets the timers of
 * a hidden page fire once a minute; a worker's are left alone, and the message
 * it sends wakes the page like any network event does.
 */
export const backgroundInterval: Interval = (ms, callback) => {
  const url = URL.createObjectURL(
    new Blob([`setInterval(() => postMessage(0), ${ms})`], { type: "text/javascript" })
  );
  const worker = new Worker(url);
  worker.onmessage = callback;
  return () => {
    worker.terminate();
    URL.revokeObjectURL(url);
  };
};
