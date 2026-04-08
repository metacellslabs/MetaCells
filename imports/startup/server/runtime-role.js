export function getRuntimeRole() {
  return 'web';
}

export function isWorkerRuntime() {
  return false;
}

export function isWebRuntime() {
  return true;
}
