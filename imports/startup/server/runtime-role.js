export function getRuntimeRole() {
  const explicit = String(process.env.METACELLS_ROLE || '')
    .trim()
    .toLowerCase();
  if (explicit === 'worker') return 'worker';
  return 'web';
}

export function isWorkerRuntime() {
  return getRuntimeRole() === 'worker';
}

export function isWebRuntime() {
  return getRuntimeRole() === 'web';
}
