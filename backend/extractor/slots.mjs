import { channel } from "node:diagnostics_channel";
import { FetchError } from "./policy.mjs";

const diagnostics = channel("readlater.processing");

// One running job and one waiter; callers acquire before loading HTML or images.
export function createSlots(contour) {
  let active = 0;
  const waiting = [];
  const stage = name => diagnostics.publish({contour, stage:name, active, waiting:waiting.length});
  function grant(resolve) {
    active = 1;
    let released = false;
    resolve(() => {
      if (released) return;
      released = true;
      active = 0;
      const next = waiting.shift();
      if (next) {
        next.signal.removeEventListener("abort", next.abort);
        if (next.signal.aborted) next.reject(next.signal.reason);
        else grant(next.resolve);
      }
      stage("released");
    });
  }
  return {
    stage,
    async acquire(signal) {
      signal.throwIfAborted();
      if (active && waiting.length) throw new FetchError("busy");
      return new Promise((resolve, reject) => {
        if (!active) { grant(resolve); return; }
        const entry = {resolve, reject, signal, abort:() => {
          waiting.splice(waiting.indexOf(entry), 1);
          signal.removeEventListener("abort", entry.abort);
          reject(signal.reason);
          stage("cancelled");
        }};
        waiting.push(entry);
        signal.addEventListener("abort", entry.abort, {once:true});
        stage("waiting");
      });
    },
  };
}
