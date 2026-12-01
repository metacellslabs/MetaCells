import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  claimNextRuntimeV2Command,
  processRuntimeV2Command,
} from './core.js';

// PostgreSQL is the durable transport for workbook continuation commands.
// Polling only claims persisted work; it never infers or repairs cell state.
export function startRuntimeV2CommandWorker(options = {}) {
  const workerId = String(options.workerId || `runtime-v2:${process.pid}:${crypto.randomUUID()}`);
  const idleMs = Math.max(25, Number(options.idleMs) || 500);
  const leaseMs = Math.max(3000, Number(options.leaseMs) || 30000);
  const isEnabled = options.isEnabled || (() => true);
  const onError = options.onError || (() => {});
  const controller = new AbortController();
  let stopped = false;

  async function consume() {
    let backoffMs = idleMs;
    while (!stopped) {
      let command = null;
      try {
        if (isEnabled()) {
          command = await claimNextRuntimeV2Command({
            workerId,
            queueFamily: 'runtime.formula',
            leaseMs,
          });
        }
        if (command) {
          await processRuntimeV2Command(command._id, { workerId, leaseMs });
          backoffMs = idleMs;
        }
      } catch (error) {
        onError(error);
        command = null;
        backoffMs = Math.min(5000, backoffMs * 2);
      }
      if (!stopped && !command) {
        try {
          await delay(backoffMs, undefined, { signal: controller.signal });
        } catch (error) {
          if (error.name !== 'AbortError') throw error;
        }
      }
    }
  }

  const done = consume();
  return {
    done,
    stop() {
      stopped = true;
      controller.abort();
      return done;
    },
  };
}
