const DEFAULT_MANIFEST_URL =
  "https://github.com/metacellslabs/metacells-desktop-releases/releases/latest/download/latest.json";

export function normalizePercent(value) {
  const number = Number.parseInt(String(value == null ? "" : value), 10);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(100, number));
}

export function hashBucket(input) {
  const value = String(input || "");
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0) % 100;
}

export function compareSemver(a, b) {
  const left = String(a || "").replace(/^v/i, "").split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const right = String(b || "").replace(/^v/i, "").split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length, 3);
  for (let index = 0; index < length; index += 1) {
    const delta = (left[index] || 0) - (right[index] || 0);
    if (delta !== 0) return delta > 0 ? 1 : -1;
  }
  return 0;
}

export function platformKey(target, arch) {
  return `${String(target || "").trim()}-${String(arch || "").trim()}`;
}

export async function shouldServeRolloutUpdate({ env, installId, version, currentVersion }) {
  if (!installId) return false;
  if (compareSemver(version, currentVersion) <= 0) return false;

  const percent = normalizePercent(env.ROLLOUT_PERCENT || env.DESKTOP_ROLLOUT_PERCENT || "0");
  const assignmentKey = `desktop:stable:${version}:${installId}`;
  const rolloutStore = env.ROLLOUT_KV || env.DESKTOP_ROLLOUT_KV || null;

  if (rolloutStore && typeof rolloutStore.get === "function") {
    const assigned = await rolloutStore.get(assignmentKey);
    if (assigned === "1") return true;
  }

  const selected = hashBucket(`${version}:${installId}`) < percent;
  if (selected && rolloutStore && typeof rolloutStore.put === "function") {
    await rolloutStore.put(assignmentKey, "1", { expirationTtl: 60 * 60 * 24 * 180 });
  }
  return selected;
}

function response(status, body, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "cache-control": "no-store",
      ...headers,
    },
  });
}

async function handleUpdateRequest(request, env) {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/desktop\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!match) {
    return response(404, "Not found");
  }

  const [, target, arch, currentVersion] = match;
  const installId = request.headers.get("x-metacells-install-id") || "";
  const manifestUrl = env.RELEASE_MANIFEST_URL || DEFAULT_MANIFEST_URL;
  const manifestResponse = await fetch(manifestUrl, {
    headers: { accept: "application/json" },
    cf: { cacheTtl: 30, cacheEverything: true },
  });
  if (!manifestResponse.ok) {
    return response(204, "");
  }

  const manifest = await manifestResponse.json();
  const version = String(manifest.version || "").replace(/^v/i, "");
  const key = platformKey(target, arch);
  const platform = manifest.platforms && manifest.platforms[key];
  if (!version || !platform || !platform.url || !platform.signature) {
    return response(204, "");
  }

  const allowed = await shouldServeRolloutUpdate({
    env,
    installId,
    version,
    currentVersion,
  });
  if (!allowed) {
    return response(204, "");
  }

  return response(
    200,
    JSON.stringify({
      version,
      pub_date: manifest.pub_date || "",
      url: platform.url,
      signature: platform.signature,
      notes: manifest.notes || "",
    }),
    { "content-type": "application/json; charset=utf-8" },
  );
}

export default {
  fetch(request, env) {
    return handleUpdateRequest(request, env || {});
  },
};
