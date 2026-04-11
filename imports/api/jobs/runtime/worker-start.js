import {
  enqueueJobToExecutionBackend,
  getJobsBackendKind,
  startJobsExecutionBackend,
} from '../backend.js';
import { JOB_STATUS } from '../constants.js';
import { Jobs } from '../store.js';

function isJetStreamStartupRepublishEnabled() {
  const explicit = String(
    process.env.METACELLS_JETSTREAM_REPUBLISH_ON_STARTUP || '',
  ).trim();
  if (!explicit) return true;
  return !/^(0|false|no|off)$/i.test(explicit);
}

function toErrorMessage(error) {
  if (!error) return 'Unknown job error';
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim();
  }
  return String(error);
}

export async function startJetStreamWorkerRuntime({
  listTypes,
  getTypeConfig,
  onDelivery,
  log,
}) {
  try {
    await startJobsExecutionBackend({
      listTypes,
      getTypeConfig,
      onDelivery,
    });

    const activeJobs = await Jobs.find(
      {
        status: {
          $in: [
            JOB_STATUS.QUEUED,
            JOB_STATUS.RETRYING,
            JOB_STATUS.LEASED,
            JOB_STATUS.RUNNING,
          ],
        },
      },
      {
        fields: {
          _id: 1,
          type: 1,
        },
        sort: { createdAt: 1 },
      },
    ).fetchAsync();

    let republished = 0;
    const shouldRepublish = isJetStreamStartupRepublishEnabled();
    if (shouldRepublish) {
      for (let index = 0; index < activeJobs.length; index += 1) {
        const job = activeJobs[index];
        try {
          await enqueueJobToExecutionBackend({
            type: String(job && job.type ? job.type : ''),
            jobId: String(job && job._id ? job._id : ''),
          });
          republished += 1;
        } catch (error) {
          log('backend.republish_error', {
            jobId: String(job && job._id ? job._id : ''),
            type: String(job && job.type ? job.type : ''),
            backend: getJobsBackendKind(),
            message: toErrorMessage(error),
          });
        }
      }
    }

    log('worker.started', {
      handlers: listTypes(),
      backend: getJobsBackendKind(),
      startupOutstandingJobs: activeJobs.length,
      republished,
      republishEnabled: shouldRepublish,
    });
  } catch (error) {
    log('worker.start_error', {
      backend: getJobsBackendKind(),
      message: toErrorMessage(error),
    });
  }
}

export async function startLocalWorkerRuntime({
  listTypes,
  scheduleType,
  recoverInterruptedJobs,
  startRecoverySweep,
  log,
}) {
  try {
    await startJobsExecutionBackend({
      listTypes,
      onEnqueueType: (type) => {
        const normalizedType = String(type || '').trim();
        if (!normalizedType) return false;
        scheduleType(normalizedType);
        return true;
      },
    });
    await recoverInterruptedJobs();
    startRecoverySweep();
    log('worker.started', {
      handlers: listTypes(),
      backend: getJobsBackendKind(),
    });
    listTypes().forEach((type) => {
      scheduleType(type);
    });
  } catch (error) {
    log('worker.start_error', {
      message: toErrorMessage(error),
    });
  }
}
