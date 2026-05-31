import JSZip from 'jszip';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods, invokeMethod, invokeMethodWithContext } from '../../../lib/rpc.js';
import { getPublicAppBaseUrl } from '../../../lib/service-defaults.js';
import {
  getHubPublishSettings,
  getSettingsDoc,
} from '../settings/index.js';
import { getAppUserById, issueAccessToken } from '../auth/index.js';
import { getRegisteredChannelConnectorById } from '../channels/connectors/index.js';
import {
  CHANNEL_AUTH_STATES,
  REQUIRED_CHANNEL_STATUSES,
} from '../../lib/cell-state.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import { scanPublishAsset } from '../publish-security/index.js';
import '../channel-packages/index.js';
import '../provider-packages/index.js';

function getAppMethodUserId(context) {
  const source = context && typeof context === 'object' ? context : {};
  return String(
    source.userId || (source.user && (source.user.id || source.user._id)) || '',
  ).trim();
}

function assertHubPublishAuthenticated(context) {
  if (getAppMethodUserId(context)) return;
  throw new AppError(
    'forbidden',
    'Sign in with Google on /hub before publishing to Hub',
  );
}

function normalizeHubNamespace(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/[-_]{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
}

async function requireHubPublishNamespace(context) {
  assertHubPublishAuthenticated(context);
  const contextUser =
    context && context.user && typeof context.user === 'object' ? context.user : null;
  const contextUsername = normalizeHubNamespace(contextUser && contextUser.username);
  if (contextUsername) return contextUsername;

  const userId = getAppMethodUserId(context);
  const storedUser = userId ? await getAppUserById(userId) : null;
  const storedUsername = normalizeHubNamespace(storedUser && storedUser.username);
  if (storedUsername) return storedUsername;

  throw new AppError(
    'username-required',
    'Choose your MetaCells username before publishing to Hub.',
  );
}

function readBearerTokenFromContext(context) {
  const request =
    context && context.request && typeof context.request === 'object'
      ? context.request
      : null;
  const header = String(
    request && request.headers && request.headers.authorization
      ? request.headers.authorization
      : '',
  ).trim();
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? String(match[1] || '').trim() : '';
}

function buildHubAuthToken(context, settings) {
  const requestToken = readBearerTokenFromContext(context);
  if (requestToken) return requestToken;

  const user = context && context.user && typeof context.user === 'object'
    ? context.user
    : null;
  if (user && getAppMethodUserId(context)) {
    return issueAccessToken(user);
  }

  return String(settings && settings.token ? settings.token : '').trim();
}

function normalizeApiBaseUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return '';
  return value.replace(/\/api\/?$/i, '').replace(/\/+$/, '');
}

function createShortDescription(description) {
  const text = String(description || '').trim().replace(/\s+/g, ' ');
  if (text.length <= 160) return text;
  return `${text.slice(0, 157).trimEnd()}...`;
}

function normalizeTagList(tags) {
  const seen = new Set();
  return (Array.isArray(tags) ? tags : [])
    .map((tag) => String(tag || '').trim().toLowerCase())
    .filter((tag) => {
      if (!tag || seen.has(tag)) return false;
      seen.add(tag);
      return true;
    });
}

function isPrivateHubVisibility(input) {
  const source = input && typeof input === 'object' ? input : {};
  return (
    source.forMeOnly === true ||
    String(source.visibility || '').trim().toLowerCase() === 'private'
  );
}

function buildAbsoluteHubUrl(apiBaseUrl, rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return '';
  let apiOrigin = '';
  try {
    apiOrigin = new URL(apiBaseUrl).origin;
  } catch (_error) {
    apiOrigin = '';
  }
  const normalizeUploadPath = (pathname) => {
    const normalized = String(pathname || '').replace(/\/api\/api\/uploads\//i, '/api/uploads/');
    if (/^\/uploads\//i.test(normalized)) {
      return `/api${normalized}`;
    }
    return normalized;
  };
  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      const normalizedPathname = normalizeUploadPath(parsed.pathname);
      if (normalizedPathname !== parsed.pathname || /^\/api\/uploads\//i.test(normalizedPathname)) {
        parsed.pathname = normalizedPathname;
        if (apiOrigin) {
          parsed.protocol = new URL(apiOrigin).protocol;
          parsed.host = new URL(apiOrigin).host;
        }
        return parsed.toString();
      }
    } catch (_error) {
      return value;
    }
    return value;
  }
  const normalizedValue = normalizeUploadPath(value);
  return `${apiBaseUrl}${normalizedValue.startsWith('/') ? '' : '/'}${normalizedValue}`;
}

function isLikelyStaticAssetUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return false;
  if (/^https?:\/\//i.test(value)) return true;
  return (
    value.startsWith('/uploads/') ||
    /\.(png|jpe?g|webp|gif|svg|mp4|webm|zip|xlsx?|json)$/i.test(value)
  );
}

function buildWorkbookPackageName(title) {
  const slug = String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'metacells-workbook'}.zip`;
}

function buildVirtualFormulaPackageName(title) {
  const slug = String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'metacells-virtual-formula'}.zip`;
}

function buildChannelPackageName(title) {
  const slug = String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'metacells-channel-package'}.zip`;
}

function buildHubSolutionUrl(apiBaseUrl, solutionId) {
  const id = String(solutionId || '').trim();
  if (!id) return '';
  return `${apiBaseUrl.replace(/\/api$/, '')}/solutions/${encodeURIComponent(id)}`;
}

function buildAppMarketplaceWorkbookUrl(solutionId) {
  const id = String(solutionId || '').trim();
  if (!id) return '';
  const appBaseUrl = getPublicAppBaseUrl().replace(/\/+$/, '');
  return `${appBaseUrl}/marketplace/workbook/${encodeURIComponent(id)}`;
}

function buildNamespaceSolutionUrl(apiBaseUrl, namespace, type, slugOrId) {
  const baseUrl = apiBaseUrl.replace(/\/api$/, '');
  const safeNamespace = normalizeHubNamespace(namespace);
  const safeType = String(type || '').trim().toLowerCase();
  const safeSlug = String(slugOrId || '').trim();
  if (!safeNamespace || !safeType || !safeSlug) return '';
  return `${baseUrl}/@${encodeURIComponent(safeNamespace)}/${encodeURIComponent(safeType)}s/${encodeURIComponent(safeSlug)}`;
}

function buildVirtualFormulaHubTags(tags, pkg) {
  const packageId = String(
    pkg && pkg.manifest && pkg.manifest.id ? pkg.manifest.id : '',
  )
    .trim()
    .toLowerCase();
  return normalizeTagList([
    ...(Array.isArray(tags) ? tags : []),
    'virtual-formula',
    packageId,
  ]);
}

function describeFetchError(error) {
  if (!error) return '';
  const message = String(error && error.message ? error.message : error).trim();
  const causeMessage =
    error && error.cause && error.cause.message
      ? String(error.cause.message).trim()
      : '';
  if (message && causeMessage && causeMessage !== message) {
    return `${message}: ${causeMessage}`;
  }
  return message || causeMessage;
}

function shouldRetryHubFetch(error) {
  const text = describeFetchError(error).toLowerCase();
  return (
    text.includes('fetch failed') ||
    text.includes('timeout') ||
    text.includes('timed out') ||
    text.includes('econnreset') ||
    text.includes('econnrefused') ||
    text.includes('enotfound') ||
    text.includes('socket') ||
    text.includes('network')
  );
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithHubRetry(url, options = {}, fetchOptions = {}) {
  const retries = Math.max(1, Number(fetchOptions.retries) || 3);
  const retryDelayMs = Math.max(0, Number(fetchOptions.retryDelayMs) || 400);
  const timeoutMs = Math.max(1_000, Number(fetchOptions.timeoutMs) || 10_000);
  let lastError = null;

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timer);
      return response;
    } catch (error) {
      clearTimeout(timer);
      const wrappedError =
        error && error.name === 'AbortError'
          ? new Error(`Hub request timed out after ${timeoutMs}ms`)
          : error;
      lastError = wrappedError;
      if (attempt >= retries || !shouldRetryHubFetch(wrappedError)) {
        throw wrappedError;
      }
      await delay(retryDelayMs * attempt);
    }
  }

  throw lastError || new Error('Hub request failed');
}

function parseDataUrlFile(image, fallbackName) {
  const source = image && typeof image === 'object' ? image : {};
  const dataUrl = String(source.dataUrl || '').trim();
  const match = dataUrl.match(/^data:([^;,]+)?;base64,(.+)$/);
  if (!match) {
    throw new AppError('invalid-image', 'Image payload must be a base64 data URL');
  }
  return {
    name: String(source.name || fallbackName || 'upload.bin').trim() || 'upload.bin',
    type: String(source.type || match[1] || 'application/octet-stream').trim(),
    buffer: Buffer.from(match[2], 'base64'),
  };
}

async function loginToHub(apiBaseUrl, settings, context = null) {
  const token = buildHubAuthToken(context, settings);
  if (token) return token;

  const username = String(
    settings && (settings.username || settings.email)
      ? settings.username || settings.email
      : '',
  ).trim();
  const password = String(settings && settings.password ? settings.password : '');
  if (!username || !password) {
    throw new AppError(
      'hub-auth-missing',
      'Sign in with Google on /hub before publishing to Hub',
    );
  }

  const response = await fetch(`${apiBaseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !String(payload && payload.token).trim()) {
    throw new AppError(
      'hub-auth-failed',
      String(payload && payload.message ? payload.message : 'Hub login failed'),
    );
  }
  return String(payload.token || '').trim();
}

async function uploadFileToHub(apiBaseUrl, token, file) {
  const formData = new FormData();
  formData.append(
    'file',
    new Blob([file.buffer], { type: file.type || 'application/octet-stream' }),
    file.name || 'upload.bin',
  );

  const response = await fetch(`${apiBaseUrl}/api/uploads`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !String(payload && payload.url).trim()) {
    throw new AppError(
      'hub-upload-failed',
      String(payload && payload.message ? payload.message : 'Hub upload failed'),
    );
  }
  return payload;
}

async function fetchJson(
  url,
  options = {},
  errorType = 'hub-request-failed',
  fetchOptions = {},
) {
  let response = null;
  try {
    response = await fetchWithHubRetry(url, options, fetchOptions);
  } catch (error) {
    throw new AppError(
      errorType,
      describeFetchError(error) || 'Hub request failed',
    );
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new AppError(
      errorType,
      String(payload && payload.message ? payload.message : 'Hub request failed'),
    );
  }
  return payload;
}

async function buildWorkbookZipBuffer(sheetData, publishInput) {
  const zip = new JSZip();
  const workbookDocument =
    sheetData && sheetData.workbook && typeof sheetData.workbook === 'object'
      ? sheetData.workbook
      : {};
  const manifest = {
    format: 'metacells-hub-package',
    version: 1,
    title: String(publishInput.title || '').trim(),
    description: String(publishInput.description || '').trim(),
    tags: Array.isArray(publishInput.tags) ? publishInput.tags : [],
    sourceSheetId: String(sheetData && sheetData._id ? sheetData._id : ''),
    sourceSheetName: String(sheetData && sheetData.name ? sheetData.name : ''),
    exportedAt: new Date().toISOString(),
    documentRevision: String(
      (sheetData && sheetData.documentRevision) || '',
    ).trim(),
    runtimeRevision: String(
      (sheetData && sheetData.runtimeRevision) || '',
    ).trim(),
  };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('workbook.json', JSON.stringify(workbookDocument, null, 2));

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function buildVirtualFormulaZipBuffer(pkg, publishInput) {
  const zip = new JSZip();
  const normalizedPackage =
    pkg && typeof pkg === 'object' ? pkg : {};
  const manifest = {
    format: 'metacells-hub-package',
    kind: 'virtual-formula',
    version: 1,
    title: String(publishInput.title || '').trim(),
    description: String(publishInput.description || '').trim(),
    tags: Array.isArray(publishInput.tags) ? publishInput.tags : [],
    exportedAt: new Date().toISOString(),
    packageId: String(
      normalizedPackage &&
        normalizedPackage.manifest &&
        normalizedPackage.manifest.id
        ? normalizedPackage.manifest.id
        : '',
    ).trim(),
    packageVersion: Number(
      normalizedPackage &&
        normalizedPackage.manifest &&
        normalizedPackage.manifest.packageVersion,
    ) || 1,
  };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file(
    'virtual-formula.package.json',
    JSON.stringify(normalizedPackage, null, 2),
  );

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function buildChannelPackageZipBuffer(pkg, publishInput) {
  const zip = new JSZip();
  const normalizedPackage = pkg && typeof pkg === 'object' ? pkg : {};
  const manifest = {
    format: 'metacells-hub-package',
    kind: 'channel',
    version: 1,
    title: String(publishInput.title || '').trim(),
    description: String(publishInput.description || '').trim(),
    tags: Array.isArray(publishInput.tags) ? publishInput.tags : [],
    exportedAt: new Date().toISOString(),
    packageId: String(
      normalizedPackage &&
        normalizedPackage.manifest &&
        normalizedPackage.manifest.id
        ? normalizedPackage.manifest.id
        : '',
    ).trim(),
    packageVersion: Number(
      normalizedPackage &&
        normalizedPackage.manifest &&
        normalizedPackage.manifest.packageVersion,
    ) || 1,
    connectorId: String(
      normalizedPackage &&
        normalizedPackage.manifest &&
        normalizedPackage.manifest.connectorId
        ? normalizedPackage.manifest.connectorId
        : '',
    ).trim(),
    providerTemplate: String(
      normalizedPackage &&
        normalizedPackage.manifest &&
        normalizedPackage.manifest.providerTemplate
        ? normalizedPackage.manifest.providerTemplate
        : '',
    ).trim(),
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('channel.package.json', JSON.stringify(normalizedPackage, null, 2));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function assertHubPublishSecurityReport(report) {
  if (!report || report.decision !== 'reject') return;
  const topFinding = Array.isArray(report.findings) && report.findings.length
    ? report.findings[0]
    : null;
  throw new AppError(
    'publish-security-rejected',
    topFinding && topFinding.title
      ? `Publish security rejected this submission: ${topFinding.title}`
      : 'Publish security rejected this submission',
    { securityReport: report },
  );
}

async function buildWorkbookPublishSecurityReport(context, input) {
  const sheetData = await invokeMethodWithContext(
    context,
    'sheets.one',
    String(input && input.sheetId ? input.sheetId : ''),
  );
  if (!sheetData) {
    throw new AppError('not-found', 'Workbook not found');
  }
  return {
    sheetData,
    securityReport: scanPublishAsset({
      kind: 'workbook',
      payload: sheetData.workbook || {},
      policy: input && input.policy,
    }),
  };
}

function buildVirtualFormulaPackagePublishSecurityReport(input) {
  const pkg = input && input.package && typeof input.package === 'object'
    ? input.package
    : {};
  return scanPublishAsset({
    kind: 'formula-package',
    payload: pkg,
    policy: input && input.policy,
  });
}

async function publishVirtualFormulaPackageToHub(apiBaseUrl, token, pkg, publishInput) {
  const title = String(publishInput.title || '').trim();
  const description = String(publishInput.description || '').trim();
  const images = Array.isArray(publishInput.images) ? publishInput.images : [];
  const hubTags = buildVirtualFormulaHubTags(publishInput.tags, pkg);
  const namespace = normalizeHubNamespace(publishInput.namespace);
  const privateVisibility = isPrivateHubVisibility(publishInput);
  const securityReport = scanPublishAsset({
    kind: 'formula-package',
    payload: pkg,
    policy: publishInput.policy,
  });
  assertHubPublishSecurityReport(securityReport);

  const zipBuffer = await buildVirtualFormulaZipBuffer(pkg, {
    title,
    description,
    tags: hubTags,
  });
  const packageUpload = await uploadFileToHub(apiBaseUrl, token, {
    name: buildVirtualFormulaPackageName(title),
    type: 'application/zip',
    buffer: zipBuffer,
  });

  const assetUploads = [];
  for (let index = 0; index < images.length; index += 1) {
    const parsed = parseDataUrlFile(images[index], `cover-${index + 1}.png`);
    const upload = await uploadFileToHub(apiBaseUrl, token, parsed);
    assetUploads.push({
      kind: 'IMAGE',
      url: String(upload.url || '').trim(),
      sortOrder: index,
    });
  }

  const version =
    String(
      pkg &&
        pkg.manifest &&
        pkg.manifest.packageVersion,
    ).trim() || new Date().toISOString().slice(0, 10);

  const solutionResponse = await fetch(`${apiBaseUrl}/api/solutions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title,
      shortDescription: createShortDescription(description),
      fullDescription: description,
      type: 'FORMULA',
      tags: hubTags,
      namespace,
      ownerNamespace: namespace,
      assets: assetUploads,
      files: [
        {
          fileKind: 'JS_PACKAGE',
          fileUrl: String(packageUpload.url || '').trim(),
          fileSize: Number(packageUpload.size) || zipBuffer.length,
          version,
        },
      ],
    }),
  });
  const solutionPayload = await solutionResponse.json().catch(() => ({}));
  if (!solutionResponse.ok || !String(solutionPayload && solutionPayload.id).trim()) {
    throw new AppError(
      'hub-submit-failed',
      String(
        solutionPayload && solutionPayload.message
          ? solutionPayload.message
          : 'Failed to create hub submission',
      ),
    );
  }

  if (privateVisibility) {
    return {
      ok: true,
      solutionId: String(solutionPayload.id || ''),
      slug: String(solutionPayload.slug || ''),
      namespace,
      status: String(solutionPayload.status || 'NEW'),
      visibility: 'private',
      dashboardUrl: `${apiBaseUrl.replace(/\/api$/, '')}/dashboard`,
      solutionUrl:
        buildNamespaceSolutionUrl(apiBaseUrl, namespace, 'formula', solutionPayload.slug || solutionPayload.id) ||
        buildHubSolutionUrl(apiBaseUrl, solutionPayload.id),
      packageId: String(pkg && pkg.manifest && pkg.manifest.id ? pkg.manifest.id : ''),
      securityReport,
      requiredChannelPackages:
        pkg &&
        pkg.definition &&
        Array.isArray(pkg.definition.requiredChannels)
          ? pkg.definition.requiredChannels
          : [],
    };
  }

  const submitResponse = await fetch(
    `${apiBaseUrl}/api/solutions/${encodeURIComponent(solutionPayload.id)}/submit`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );
  const submitPayload = await submitResponse.json().catch(() => ({}));
  if (!submitResponse.ok) {
    throw new AppError(
      'hub-submit-review-failed',
      String(
        submitPayload && submitPayload.message
          ? submitPayload.message
          : 'Failed to submit virtual formula for hub review',
      ),
    );
  }

  return {
    ok: true,
    solutionId: String(solutionPayload.id || ''),
    slug: String(solutionPayload.slug || ''),
    namespace,
    status: String(submitPayload.status || solutionPayload.status || ''),
    visibility: 'public',
    dashboardUrl: `${apiBaseUrl.replace(/\/api$/, '')}/dashboard`,
    solutionUrl:
      buildNamespaceSolutionUrl(apiBaseUrl, namespace, 'formula', solutionPayload.slug || solutionPayload.id) ||
      buildHubSolutionUrl(apiBaseUrl, solutionPayload.id),
    packageId: String(pkg && pkg.manifest && pkg.manifest.id ? pkg.manifest.id : ''),
    securityReport,
    requiredChannelPackages:
      pkg &&
      pkg.definition &&
      Array.isArray(pkg.definition.requiredChannels)
        ? pkg.definition.requiredChannels
        : [],
  };
}

async function ensureRequiredFormulaChannelsInstalled(requirements, context = null) {
  const source = requirements && typeof requirements === 'object' ? requirements : {};
  const requiredPackages = Array.isArray(source.requiredChannelPackages)
    ? source.requiredChannelPackages
    : [];
  if (!requiredPackages.length) {
    return { packages: [], activatedChannels: [] };
  }

  const settingsDoc = await getSettingsDoc(context);
  const existingChannels = Array.isArray(settingsDoc && settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels
    : [];
  const installedPackages = await invokeMethod('channelPackages.listLocalPackages');
  const installedByManifestId = new Set(
    (Array.isArray(installedPackages) ? installedPackages : [])
      .map((item) => String(item && item.manifest && item.manifest.id ? item.manifest.id : '').trim())
      .filter(Boolean),
  );

  const importedPackages = [];
  const activatedChannels = [];

  for (let index = 0; index < requiredPackages.length; index += 1) {
    const required = requiredPackages[index] && typeof requiredPackages[index] === 'object'
      ? requiredPackages[index]
      : {};
    const blueprintId = String(required.blueprintId || required.id || '').trim();
    const connectorId = String(required.connectorId || '').trim();
    if (!blueprintId || !connectorId) continue;

    let pkg = null;
    try {
      pkg = await invokeMethod('channelPackages.exportBlueprintPackage', blueprintId);
    } catch (_error) {
      pkg = null;
    }
    if (!pkg || !pkg.manifest) continue;

    const packageId = String(pkg.manifest.id || '').trim();
    const executableBuiltIn = !!(pkg && pkg.metadata && pkg.metadata.executableBuiltIn);
    if (!installedByManifestId.has(packageId)) {
      const imported = await invokeMethod('channelPackages.importPackage', {
        package: pkg,
        publishState: 'published',
      });
      importedPackages.push({
        packageId,
        connectorId,
        blueprintId,
        installable: !!(imported && imported.installable),
      });
      installedByManifestId.add(packageId);
    }

    const alreadyConfigured = existingChannels.some(
      (channel) =>
        channel &&
        (String(channel.packageId || '').trim() === packageId ||
          String(channel.connectorId || '').trim() === connectorId),
    );
    if (!alreadyConfigured && executableBuiltIn) {
      const activation = await invokeMethodWithContext(
        context,
        'settings.addCommunicationChannelPackage',
        packageId,
      );
      activatedChannels.push({
        packageId,
        connectorId,
        channelId: String((activation && activation.channelId) || ''),
      });
      existingChannels.push({
        packageId,
        connectorId,
      });
    }
  }

  return {
    packages: importedPackages,
    activatedChannels,
  };
}

function normalizeRequiredChannelPackageInput(entry) {
  const source = entry && typeof entry === 'object' ? entry : {};
  return {
    id: String(source.id || source.blueprintId || '').trim(),
    blueprintId: String(source.blueprintId || source.id || '').trim(),
    connectorId: String(source.connectorId || '').trim(),
    providerTemplate: String(source.providerTemplate || 'channel').trim(),
    provider: String(source.provider || '').trim(),
    label: String(source.label || source.connectorId || '').trim(),
    oauth:
      source.oauth === true ||
      String(source.authKind || '').trim().toLowerCase() === 'oauth',
    authKind: String(source.authKind || '').trim(),
    summary: String(source.summary || '').trim(),
  };
}

function listUniqueRequiredChannelPackages(value) {
  const seen = new Set();
  return (Array.isArray(value) ? value : [])
    .map(normalizeRequiredChannelPackageInput)
    .filter((entry) => {
      if (!entry.blueprintId || !entry.connectorId) return false;
      const key = `${entry.blueprintId}::${entry.connectorId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function buildRequiredChannelStatusMessage(status, { connector, channel, oauth }) {
  const connectorName = String(
    (connector && connector.name) || (connector && connector.id) || 'channel',
  ).trim();
  if (status === REQUIRED_CHANNEL_STATUSES.READY) {
    return `${connectorName} is connected.`;
  }
  if (status === REQUIRED_CHANNEL_STATUSES.UNSUPPORTED) {
    return `${connectorName} is not available in this app build.`;
  }
  if (!channel) {
    return oauth
      ? `Connect ${connectorName} to finish setup.`
      : `Finish ${connectorName} setup on web before the first run.`;
  }
  if (channel.enabled === false) {
    return `Enable ${connectorName} before the first run.`;
  }
  if (status === REQUIRED_CHANNEL_STATUSES.NEEDS_OAUTH) {
    return `Connect ${connectorName} to finish setup.`;
  }
  return `Finish ${connectorName} setup on web before the first run.`;
}

function pickConfiguredChannelForRequirement(channels, required, activatedChannels = []) {
  const requiredConnectorId = String(required && required.connectorId || '').trim();
  if (!requiredConnectorId) return null;
  const activatedMatch = (Array.isArray(activatedChannels) ? activatedChannels : []).find(
    (entry) =>
      entry &&
      String(entry.connectorId || '').trim() === requiredConnectorId &&
      String(entry.channelId || '').trim(),
  );
  const activatedChannelId = String(activatedMatch && activatedMatch.channelId || '').trim();
  const configuredChannels = Array.isArray(channels) ? channels : [];
  if (activatedChannelId) {
    const exactActivated = configuredChannels.find(
      (entry) => entry && String(entry.id || '').trim() === activatedChannelId,
    );
    if (exactActivated) return exactActivated;
  }
  return (
    configuredChannels.find(
      (entry) =>
        entry &&
        String(entry.connectorId || '').trim() === requiredConnectorId &&
        entry.enabled !== false,
    ) ||
    configuredChannels.find(
      (entry) =>
        entry &&
        String(entry.connectorId || '').trim() === requiredConnectorId,
    ) ||
    null
  );
}

function buildResolvedRequiredChannelState(required, channel, connector) {
  const supportsOauth = !!(
    (connector && connector.capabilities && connector.capabilities.oauth) ||
    required.oauth
  );
  const normalizedAuthState = String(channel && channel.authState || '').trim().toLowerCase();
  const normalizedStatus = String(channel && channel.status || '').trim().toLowerCase();
  const hasOauthGrant = String(channel && channel.oauthGrantId || '').trim().length > 0;
  const isEnabled = !!(channel && channel.enabled !== false);
  let status = REQUIRED_CHANNEL_STATUSES.MISSING;
  if (!connector) {
    status = REQUIRED_CHANNEL_STATUSES.UNSUPPORTED;
  } else if (!channel) {
    status = supportsOauth
      ? REQUIRED_CHANNEL_STATUSES.NEEDS_OAUTH
      : REQUIRED_CHANNEL_STATUSES.NEEDS_MANUAL_CONFIG;
  } else if (!isEnabled) {
    status = REQUIRED_CHANNEL_STATUSES.NEEDS_MANUAL_CONFIG;
  } else if (supportsOauth) {
    status =
      normalizedAuthState === CHANNEL_AUTH_STATES.CONNECTED ||
        normalizedStatus === CHANNEL_AUTH_STATES.CONNECTED ||
        hasOauthGrant
        ? REQUIRED_CHANNEL_STATUSES.READY
        : REQUIRED_CHANNEL_STATUSES.NEEDS_OAUTH;
  } else {
    status =
      normalizedAuthState === CHANNEL_AUTH_STATES.CONNECTED ||
        normalizedStatus === CHANNEL_AUTH_STATES.CONNECTED
        ? REQUIRED_CHANNEL_STATUSES.READY
        : REQUIRED_CHANNEL_STATUSES.NEEDS_MANUAL_CONFIG;
  }
  return {
    status,
    oauth: supportsOauth,
    message: buildRequiredChannelStatusMessage(status, {
      connector,
      channel,
      oauth: supportsOauth,
    }),
  };
}

async function buildRequiredChannelConnectUrl(required, channel, resolved, context) {
  if (
    !channel ||
    !resolved ||
    resolved.status !== REQUIRED_CHANNEL_STATUSES.NEEDS_OAUTH ||
    !resolved.oauth
  ) {
    return '';
  }
  const connectorId = String(required && required.connectorId ? required.connectorId : '').trim();
  if (!connectorId) return '';
  try {
    const payload = await invokeMethodWithContext(
      context,
      'channels.oauth.getConnectUrl',
      {
        channelId: String(channel.id || '').trim(),
        clientType: 'mobile',
        returnTo: `metacells://oauth?provider=${connectorId}`,
      },
    );
    return String(
      (payload && (payload.authUrl || payload.url)) || '',
    ).trim();
  } catch (_error) {
    return '';
  }
}

async function publishChannelPackageToHub(apiBaseUrl, token, pkg, publishInput) {
  const title = String(publishInput.title || '').trim();
  const description = String(publishInput.description || '').trim();
  const images = Array.isArray(publishInput.images) ? publishInput.images : [];
  const privateVisibility = isPrivateHubVisibility(publishInput);
  const tags = normalizeTagList([
    ...(Array.isArray(publishInput.tags) ? publishInput.tags : []),
    'channel',
    'channel-package',
    String(pkg && pkg.manifest && pkg.manifest.providerTemplate ? pkg.manifest.providerTemplate : '').trim(),
    String(pkg && pkg.manifest && pkg.manifest.connectorId ? pkg.manifest.connectorId : '').trim(),
  ]);

  const zipBuffer = await buildChannelPackageZipBuffer(pkg, {
    title,
    description,
    tags,
  });
  const packageUpload = await uploadFileToHub(apiBaseUrl, token, {
    name: buildChannelPackageName(title),
    type: 'application/zip',
    buffer: zipBuffer,
  });

  const assetUploads = [];
  for (let index = 0; index < images.length; index += 1) {
    const parsed = parseDataUrlFile(images[index], `cover-${index + 1}.png`);
    const upload = await uploadFileToHub(apiBaseUrl, token, parsed);
    assetUploads.push({
      kind: 'IMAGE',
      url: String(upload.url || '').trim(),
      sortOrder: index,
    });
  }

  const version =
    String(pkg && pkg.manifest && pkg.manifest.packageVersion).trim() ||
    new Date().toISOString().slice(0, 10);

  const solutionResponse = await fetch(`${apiBaseUrl}/api/solutions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title,
      shortDescription: createShortDescription(description),
      fullDescription: description,
      type: 'CHANNEL',
      tags,
      assets: assetUploads,
      files: [
        {
          fileKind: 'JS_PACKAGE',
          fileUrl: String(packageUpload.url || '').trim(),
          fileSize: Number(packageUpload.size) || zipBuffer.length,
          version,
        },
      ],
    }),
  });
  const solutionPayload = await solutionResponse.json().catch(() => ({}));
  if (!solutionResponse.ok || !String(solutionPayload && solutionPayload.id).trim()) {
    throw new AppError(
      'hub-submit-failed',
      String(
        solutionPayload && solutionPayload.message
          ? solutionPayload.message
          : 'Failed to create hub channel submission',
      ),
    );
  }

  if (privateVisibility) {
    return {
      ok: true,
      solutionId: String(solutionPayload.id || ''),
      slug: String(solutionPayload.slug || ''),
      status: String(solutionPayload.status || 'NEW'),
      visibility: 'private',
      dashboardUrl: `${apiBaseUrl.replace(/\/api$/, '')}/dashboard`,
      packageId: String(pkg && pkg.manifest && pkg.manifest.id ? pkg.manifest.id : ''),
    };
  }

  const submitResponse = await fetch(
    `${apiBaseUrl}/api/solutions/${encodeURIComponent(solutionPayload.id)}/submit`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );
  const submitPayload = await submitResponse.json().catch(() => ({}));
  if (!submitResponse.ok) {
    throw new AppError(
      'hub-submit-review-failed',
      String(
        submitPayload && submitPayload.message
          ? submitPayload.message
          : 'Failed to submit channel package for hub review',
      ),
    );
  }

  return {
    ok: true,
    solutionId: String(solutionPayload.id || ''),
    slug: String(solutionPayload.slug || ''),
    status: String(submitPayload.status || solutionPayload.status || ''),
    visibility: 'public',
    dashboardUrl: `${apiBaseUrl.replace(/\/api$/, '')}/dashboard`,
    packageId: String(pkg && pkg.manifest && pkg.manifest.id ? pkg.manifest.id : ''),
  };
}

registerMethods({
  async 'hub.listMarketplaceWorkbooks'(searchQuery) {
    check(searchQuery, Match.Maybe(String));
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }

    const normalizedSearchQuery = String(searchQuery || "").trim();
    const url = normalizedSearchQuery
      ? `${apiBaseUrl}/api/solutions/semantic-search?type=WORKBOOK&q=${encodeURIComponent(normalizedSearchQuery)}`
      : `${apiBaseUrl}/api/solutions?type=WORKBOOK`;
    const payload = await fetchJson(url, {}, 'hub-marketplace-list-failed');
    const items = Array.isArray(payload) ? payload : [];
    return items.map((item) => {
      const files = Array.isArray(item && item.files) ? item.files : [];
      const assets = Array.isArray(item && item.assets) ? item.assets : [];
      const primaryFile = files[0] || null;
      const primaryAsset = assets[0] || null;
      return {
        id: String((item && item.id) || ''),
        slug: String((item && item.slug) || ''),
        title: String((item && item.title) || ''),
        shortDescription: String((item && item.shortDescription) || ''),
        fullDescription: String((item && item.fullDescription) || ''),
        tags: Array.isArray(item && item.tags) ? item.tags : [],
        downloadsCount: Number((item && item.downloadsCount) || 0),
        starsCount: Number((item && item.starsCount) || 0),
        publishedAt: item && item.publishedAt ? item.publishedAt : null,
        authorName: String(
          (item && item.author && item.author.name) || '',
        ).trim(),
        previewImageUrl:
          primaryAsset && isLikelyStaticAssetUrl(primaryAsset.url)
          ? buildAbsoluteHubUrl(apiBaseUrl, primaryAsset.url)
          : '',
        fileUrl:
          primaryFile && isLikelyStaticAssetUrl(primaryFile.fileUrl)
            ? buildAbsoluteHubUrl(apiBaseUrl, primaryFile.fileUrl)
            : '',
        fileKind: String((primaryFile && primaryFile.fileKind) || ''),
      };
    });
  },

  async 'hub.listMarketplaceVirtualFormulas'(searchQuery) {
    check(searchQuery, Match.Maybe(String));
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }

    const normalizedSearchQuery = String(searchQuery || '').trim();
    const url = normalizedSearchQuery
      ? `${apiBaseUrl}/api/solutions/semantic-search?type=FORMULA&q=${encodeURIComponent(normalizedSearchQuery)}`
      : `${apiBaseUrl}/api/solutions?type=FORMULA`;
    const payload = await fetchJson(url, {}, 'hub-marketplace-list-failed');
    const items = Array.isArray(payload) ? payload : [];
    return items.map((item) => {
      const files = Array.isArray(item && item.files) ? item.files : [];
      const assets = Array.isArray(item && item.assets) ? item.assets : [];
      const primaryFile = files[0] || null;
      const primaryAsset = assets[0] || null;
      return {
        id: String((item && item.id) || ''),
        slug: String((item && item.slug) || ''),
        title: String((item && item.title) || ''),
        shortDescription: String((item && item.shortDescription) || ''),
        fullDescription: String((item && item.fullDescription) || ''),
        tags: Array.isArray(item && item.tags) ? item.tags : [],
        downloadsCount: Number((item && item.downloadsCount) || 0),
        starsCount: Number((item && item.starsCount) || 0),
        publishedAt: item && item.publishedAt ? item.publishedAt : null,
        authorName: String(
          (item && item.author && item.author.name) || '',
        ).trim(),
        previewImageUrl:
          primaryAsset && isLikelyStaticAssetUrl(primaryAsset.url)
            ? buildAbsoluteHubUrl(apiBaseUrl, primaryAsset.url)
            : '',
        fileUrl:
          primaryFile && isLikelyStaticAssetUrl(primaryFile.fileUrl)
            ? buildAbsoluteHubUrl(apiBaseUrl, primaryFile.fileUrl)
            : '',
        fileKind: String((primaryFile && primaryFile.fileKind) || ''),
      };
    });
  },

  async 'hub.listMarketplaceChannels'(searchQuery) {
    check(searchQuery, Match.Maybe(String));
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }
    const normalizedSearchQuery = String(searchQuery || '').trim();
    const url = normalizedSearchQuery
      ? `${apiBaseUrl}/api/solutions/semantic-search?type=CHANNEL&q=${encodeURIComponent(normalizedSearchQuery)}`
      : `${apiBaseUrl}/api/solutions?type=CHANNEL`;
    const payload = await fetchJson(url, {}, 'hub-marketplace-list-failed');
    const items = Array.isArray(payload) ? payload : [];
    return items.map((item) => {
      const files = Array.isArray(item && item.files) ? item.files : [];
      const assets = Array.isArray(item && item.assets) ? item.assets : [];
      const primaryFile = files[0] || null;
      const primaryAsset = assets[0] || null;
      return {
        id: String((item && item.id) || ''),
        slug: String((item && item.slug) || ''),
        title: String((item && item.title) || ''),
        shortDescription: String((item && item.shortDescription) || ''),
        fullDescription: String((item && item.fullDescription) || ''),
        tags: Array.isArray(item && item.tags) ? item.tags : [],
        downloadsCount: Number((item && item.downloadsCount) || 0),
        starsCount: Number((item && item.starsCount) || 0),
        publishedAt: item && item.publishedAt ? item.publishedAt : null,
        authorName: String((item && item.author && item.author.name) || '').trim(),
        previewImageUrl:
          primaryAsset && isLikelyStaticAssetUrl(primaryAsset.url)
            ? buildAbsoluteHubUrl(apiBaseUrl, primaryAsset.url)
            : '',
        fileUrl:
          primaryFile && isLikelyStaticAssetUrl(primaryFile.fileUrl)
            ? buildAbsoluteHubUrl(apiBaseUrl, primaryFile.fileUrl)
            : '',
        fileKind: String((primaryFile && primaryFile.fileKind) || ''),
      };
    });
  },

  async 'hub.listMarketplaceProviders'(searchQuery) {
    check(searchQuery, Match.Maybe(String));
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }
    const normalizedSearchQuery = String(searchQuery || '').trim();
    const url = normalizedSearchQuery
      ? `${apiBaseUrl}/api/solutions/semantic-search?type=PROVIDER&q=${encodeURIComponent(normalizedSearchQuery)}`
      : `${apiBaseUrl}/api/solutions?type=PROVIDER`;
    const payload = await fetchJson(url, {}, 'hub-marketplace-list-failed');
    const items = Array.isArray(payload) ? payload : [];
    return items.map((item) => {
      const files = Array.isArray(item && item.files) ? item.files : [];
      const assets = Array.isArray(item && item.assets) ? item.assets : [];
      const primaryFile = files[0] || null;
      const primaryAsset = assets[0] || null;
      return {
        id: String((item && item.id) || ''),
        slug: String((item && item.slug) || ''),
        title: String((item && item.title) || ''),
        shortDescription: String((item && item.shortDescription) || ''),
        fullDescription: String((item && item.fullDescription) || ''),
        tags: Array.isArray(item && item.tags) ? item.tags : [],
        downloadsCount: Number((item && item.downloadsCount) || 0),
        starsCount: Number((item && item.starsCount) || 0),
        publishedAt: item && item.publishedAt ? item.publishedAt : null,
        authorName: String((item && item.author && item.author.name) || '').trim(),
        previewImageUrl:
          primaryAsset && isLikelyStaticAssetUrl(primaryAsset.url)
            ? buildAbsoluteHubUrl(apiBaseUrl, primaryAsset.url)
            : '',
        fileUrl:
          primaryFile && isLikelyStaticAssetUrl(primaryFile.fileUrl)
            ? buildAbsoluteHubUrl(apiBaseUrl, primaryFile.fileUrl)
            : '',
        fileKind: String((primaryFile && primaryFile.fileKind) || ''),
      };
    });
  },

  async 'hub.importMarketplaceWorkbook'(solution) {
    check(solution, {
      id: String,
      slug: String,
      title: String,
    });

    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }

    const solutionId = String((solution && solution.id) || '').trim();
    if (!solutionId) {
      throw new AppError(
        'hub-import-missing-id',
        'Marketplace workbook is missing its hub solution id',
      );
    }

    const downloadPayload = await fetchJson(
      `${apiBaseUrl}/api/solutions/${encodeURIComponent(solutionId)}/download`,
      {
        method: 'POST',
      },
      'hub-import-download-failed',
      {
        timeoutMs: 30_000,
        retries: 4,
      },
    );
    const fileUrl = buildAbsoluteHubUrl(apiBaseUrl, downloadPayload && downloadPayload.url);
    if (!fileUrl) {
      throw new AppError(
        'hub-import-missing-file',
        'Hub did not return a downloadable workbook package',
      );
    }

    let response = null;
    try {
      response = await fetchWithHubRetry(fileUrl, {}, {
        retries: 3,
        retryDelayMs: 500,
        timeoutMs: 15_000,
      });
    } catch (error) {
      throw new AppError(
        'hub-import-download-failed',
        describeFetchError(error) || 'Failed to download virtual formula package',
      );
    }
    if (!response.ok) {
      throw new AppError(
        'hub-import-download-failed',
        `Failed to download workbook package [${response.status}]`,
      );
    }
    const arrayBuffer = await response.arrayBuffer();
    const zip = await JSZip.loadAsync(Buffer.from(arrayBuffer));
    const workbookEntry = zip.file('workbook.json');
    if (!workbookEntry) {
      throw new AppError(
        'hub-import-invalid-package',
        'Workbook package is missing workbook.json',
      );
    }
    const workbookText = await workbookEntry.async('string');
    let workbookDocument = {};
    try {
      workbookDocument = JSON.parse(workbookText);
    } catch (_error) {
      throw new AppError(
        'hub-import-invalid-package',
        'Workbook package contains invalid workbook.json',
      );
    }

    const workbook = decodeWorkbookDocument(workbookDocument);
    const nextName = String(solution && solution.title ? solution.title : '').trim() || 'Imported workbook';
    const sheetId = await invokeMethodWithContext(this, 'sheets.create', nextName);
    await invokeMethodWithContext(this, 'sheets.saveWorkbook', sheetId, workbook);
    return {
      sheetId: String(sheetId || ''),
      name: nextName,
    };
  },

  async 'hub.importMarketplaceVirtualFormula'(input) {
    check(input, {
      solution: {
        id: String,
        slug: Match.Maybe(String),
        title: Match.Maybe(String),
      },
      ownerId: Match.Maybe(String),
      bindingEntries: Match.Maybe([Object]),
      configurableCellOverrides: Match.Maybe([Object]),
      publishState: Match.Maybe(String),
      allowPendingBindings: Match.Maybe(Boolean),
    });

    const solution = input && input.solution ? input.solution : {};
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }

    const solutionId = String((solution && solution.id) || '').trim();
    if (!solutionId) {
      throw new AppError(
        'hub-import-missing-id',
        'Marketplace virtual formula is missing its hub solution id',
      );
    }

    const downloadPayload = await fetchJson(
      `${apiBaseUrl}/api/solutions/${encodeURIComponent(solutionId)}/download`,
      {
        method: 'POST',
      },
      'hub-import-download-failed',
      {
        timeoutMs: 30_000,
        retries: 4,
      },
    );
    const fileUrl = buildAbsoluteHubUrl(
      apiBaseUrl,
      downloadPayload && downloadPayload.url,
    );
    if (!fileUrl) {
      throw new AppError(
        'hub-import-missing-file',
        'Hub did not return a downloadable virtual formula package',
      );
    }

    let response = null;
    try {
      response = await fetchWithHubRetry(fileUrl, {}, {
        retries: 3,
        retryDelayMs: 500,
        timeoutMs: 15_000,
      });
    } catch (error) {
      throw new AppError(
        'hub-import-download-failed',
        describeFetchError(error) || 'Failed to download virtual formula package',
      );
    }
    if (!response.ok) {
      throw new AppError(
        'hub-import-download-failed',
        `Failed to download virtual formula package [${response.status}]`,
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    const zip = await JSZip.loadAsync(Buffer.from(arrayBuffer));
    const packageEntry =
      zip.file('virtual-formula.package.json') || zip.file('package.json');
    if (!packageEntry) {
      throw new AppError(
        'hub-import-invalid-package',
        'Virtual formula package is missing virtual-formula.package.json',
      );
    }

    const packageText = await packageEntry.async('string');
    let pkg = {};
    try {
      pkg = JSON.parse(packageText);
    } catch (_error) {
      throw new AppError(
        'hub-import-invalid-package',
        'Virtual formula package contains invalid JSON',
      );
    }

    const preview = await invokeMethod('virtualFormulas.previewImportPackage', pkg);
    const channelSetup = await ensureRequiredFormulaChannelsInstalled(
      preview.requirements,
      this,
    );
    const publishState = String(input.publishState || 'published').trim() || 'published';
    const shouldInstall =
      Array.isArray(input.bindingEntries) || Array.isArray(input.configurableCellOverrides);

    if (!shouldInstall) {
      const definition = await invokeMethod('virtualFormulas.importDefinition', {
        package: preview.package,
        publishState,
      });
      return {
        package: preview.package,
        requirements: preview.requirements,
        definition,
        channelSetup,
      };
    }

    const installed = await invokeMethod('virtualFormulas.installPackage', {
      package: preview.package,
      publishState,
      ownerId: String(input.ownerId || '').trim(),
      bindingEntries: Array.isArray(input.bindingEntries) ? input.bindingEntries : [],
      configurableCellOverrides: Array.isArray(input.configurableCellOverrides)
        ? input.configurableCellOverrides
        : [],
      allowPendingBindings: input.allowPendingBindings === true,
    });
    return {
      ...installed,
      channelSetup,
    };
  },

  async 'hub.resolveInstallRequiredChannels'(input) {
    check(input, {
      requiredChannelPackages: Match.Maybe([Object]),
    });

    if (!getAppMethodUserId(this)) {
      throw new AppError('forbidden', 'Sign in required');
    }

    const requiredChannelPackages = listUniqueRequiredChannelPackages(
      input && input.requiredChannelPackages,
    );
    if (!requiredChannelPackages.length) {
      return {
        ok: true,
        requiredChannels: [],
        dependenciesReady: true,
        channelSetup: { packages: [], activatedChannels: [] },
      };
    }

    const channelSetup = await ensureRequiredFormulaChannelsInstalled(
      { requiredChannelPackages },
      this,
    );
    const settingsDoc = await getSettingsDoc(this);
    const configuredChannels = Array.isArray(settingsDoc && settingsDoc.communicationChannels)
      ? settingsDoc.communicationChannels
      : [];
    const requiredChannels = await Promise.all(requiredChannelPackages.map(async (required) => {
      const connector = getRegisteredChannelConnectorById(required.connectorId);
      const channel = pickConfiguredChannelForRequirement(
        configuredChannels,
        required,
        channelSetup && channelSetup.activatedChannels,
      );
      const resolved = buildResolvedRequiredChannelState(required, channel, connector);
      const connectUrl = await buildRequiredChannelConnectUrl(
        required,
        channel,
        resolved,
        this,
      );
      return {
        connectorId: required.connectorId,
        label: required.label || String(connector && connector.name || required.connectorId),
        oauth: resolved.oauth,
        authKind: required.authKind,
        summary: required.summary,
        providerTemplate: required.providerTemplate,
        provider: required.provider,
        blueprintId: required.blueprintId,
        channelId: String(channel && channel.id || '').trim(),
        channelLabel: String(channel && channel.label || '').trim(),
        packageId: String(channel && channel.packageId || '').trim(),
        enabled: !!(channel && channel.enabled !== false),
        status: resolved.status,
        message: resolved.message,
        authState: String(channel && channel.authState || '').trim(),
        accountLabel: String(channel && channel.accountLabel || '').trim(),
        externalAccountId: String(channel && channel.externalAccountId || '').trim(),
        oauthGrantId: String(channel && channel.oauthGrantId || '').trim(),
        connectUrl,
      };
    }));

    return {
      ok: true,
      requiredChannels,
      dependenciesReady: requiredChannels.every(
        (entry) => String(entry && entry.status || '') === REQUIRED_CHANNEL_STATUSES.READY,
      ),
      channelSetup,
    };
  },

  async 'hub.importMarketplaceChannel'(input) {
    check(input, {
      solution: {
        id: String,
        slug: Match.Maybe(String),
        title: Match.Maybe(String),
      },
      publishState: Match.Maybe(String),
    });
    const solution = input && input.solution ? input.solution : {};
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }
    const solutionId = String((solution && solution.id) || '').trim();
    if (!solutionId) {
      throw new AppError(
        'hub-import-missing-id',
        'Marketplace channel package is missing its hub solution id',
      );
    }
    const downloadPayload = await fetchJson(
      `${apiBaseUrl}/api/solutions/${encodeURIComponent(solutionId)}/download`,
      { method: 'POST' },
      'hub-import-download-failed',
    );
    const fileUrl = buildAbsoluteHubUrl(apiBaseUrl, downloadPayload && downloadPayload.url);
    if (!fileUrl) {
      throw new AppError(
        'hub-import-missing-file',
        'Hub did not return a downloadable channel package',
      );
    }
    const response = await fetch(fileUrl);
    if (!response.ok) {
      throw new AppError(
        'hub-import-download-failed',
        `Failed to download channel package [${response.status}]`,
      );
    }
    const arrayBuffer = await response.arrayBuffer();
    const zip = await JSZip.loadAsync(Buffer.from(arrayBuffer));
    const packageEntry = zip.file('channel.package.json') || zip.file('package.json');
    if (!packageEntry) {
      throw new AppError(
        'hub-import-invalid-package',
        'Channel package is missing channel.package.json',
      );
    }
    const packageText = await packageEntry.async('string');
    let pkg = {};
    try {
      pkg = JSON.parse(packageText);
    } catch (_error) {
      throw new AppError(
        'hub-import-invalid-package',
        'Channel package contains invalid JSON',
      );
    }
    const preview = await invokeMethod('channelPackages.previewImportPackage', pkg);
    const publishState = String(input.publishState || 'installed').trim() || 'installed';
    const imported = await invokeMethod('channelPackages.importPackage', {
      package: preview.package,
      publishState,
    });
    return {
      package: preview.package,
      installable: preview.installable,
      mode: preview.mode,
      definition: imported.definition,
    };
  },

  async 'hub.importMarketplaceProvider'(input) {
    check(input, {
      solution: {
        id: String,
        slug: Match.Maybe(String),
        title: Match.Maybe(String),
      },
      publishState: Match.Maybe(String),
    });
    const solution = input && input.solution ? input.solution : {};
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }
    const solutionId = String((solution && solution.id) || '').trim();
    if (!solutionId) {
      throw new AppError(
        'hub-import-missing-id',
        'Marketplace provider package is missing its hub solution id',
      );
    }
    const downloadPayload = await fetchJson(
      `${apiBaseUrl}/api/solutions/${encodeURIComponent(solutionId)}/download`,
      { method: 'POST' },
      'hub-import-download-failed',
    );
    const fileUrl = buildAbsoluteHubUrl(apiBaseUrl, downloadPayload && downloadPayload.url);
    if (!fileUrl) {
      throw new AppError(
        'hub-import-missing-file',
        'Hub did not return a downloadable provider package',
      );
    }
    const response = await fetch(fileUrl);
    if (!response.ok) {
      throw new AppError(
        'hub-import-download-failed',
        `Failed to download provider package [${response.status}]`,
      );
    }
    const arrayBuffer = await response.arrayBuffer();
    const zip = await JSZip.loadAsync(Buffer.from(arrayBuffer));
    const packageEntry = zip.file('provider.package.json') || zip.file('package.json');
    if (!packageEntry) {
      throw new AppError(
        'hub-import-invalid-package',
        'Provider package is missing provider.package.json',
      );
    }
    const packageText = await packageEntry.async('string');
    let pkg = {};
    try {
      pkg = JSON.parse(packageText);
    } catch (_error) {
      throw new AppError(
        'hub-import-invalid-package',
        'Provider package contains invalid JSON',
      );
    }
    const preview = await invokeMethod('providerPackages.previewImportPackage', pkg);
    const publishState = String(input.publishState || 'installed').trim() || 'installed';
    const imported = await invokeMethod('providerPackages.importPackage', {
      package: preview.package,
      publishState,
    });
    return {
      package: preview.package,
      definition: imported.definition,
      runtimeState: imported.runtimeState,
      runtime: preview.runtime,
    };
  },

  async 'hub.precheckPublishWorkbook'(input) {
    check(input, {
      sheetId: String,
      policy: Match.Maybe(Object),
    });
    const { securityReport } = await buildWorkbookPublishSecurityReport(this, input);
    return securityReport;
  },

  async 'hub.precheckVirtualFormula'(input) {
    check(input, {
      definitionId: String,
      policy: Match.Maybe(Object),
    });
    const definitionId = String(input && input.definitionId ? input.definitionId : '').trim();
    if (!definitionId) {
      throw new AppError('virtual-formula-not-found', 'Virtual formula definition id is required');
    }
    const pkg = await invokeMethod('virtualFormulas.exportDefinition', definitionId);
    if (!pkg || typeof pkg !== 'object') {
      throw new AppError(
        'virtual-formula-not-found',
        'Virtual formula definition could not be exported',
      );
    }
    return scanPublishAsset({
      kind: 'formula-package',
      payload: pkg,
      policy: input && input.policy,
    });
  },

  async 'hub.precheckVirtualFormulaPackage'(input) {
    check(input, {
      package: Object,
      policy: Match.Maybe(Object),
    });
    return buildVirtualFormulaPackagePublishSecurityReport(input);
  },

  async 'hub.publishWorkbook'(input) {
    check(input, {
      sheetId: String,
      title: String,
      description: String,
      tags: Match.Maybe([String]),
      visibility: Match.Maybe(String),
      forMeOnly: Match.Maybe(Boolean),
      policy: Match.Maybe(Object),
      images: Match.Maybe([
        {
          name: Match.Maybe(String),
          type: Match.Maybe(String),
          dataUrl: String,
        },
      ]),
    });
    const namespace = await requireHubPublishNamespace(this);

    const title = String(input && input.title ? input.title : '').trim();
    const description = String(
      input && input.description ? input.description : '',
    ).trim();
    const tags = normalizeTagList(input && input.tags);
    const images = Array.isArray(input && input.images) ? input.images : [];
    const privateVisibility = isPrivateHubVisibility(input);

    if (title.length < 3) {
      throw new AppError('invalid-title', 'Title must be at least 3 characters');
    }
    if (description.length < 20) {
      throw new AppError(
        'invalid-description',
        'Description must be at least 20 characters',
      );
    }

    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }

    const token = await loginToHub(apiBaseUrl, settings, this);
    const { sheetData, securityReport } = await buildWorkbookPublishSecurityReport(
      this,
      input,
    );
    assertHubPublishSecurityReport(securityReport);

    const zipBuffer = await buildWorkbookZipBuffer(sheetData, {
      title,
      description,
      tags,
    });
    const workbookUpload = await uploadFileToHub(apiBaseUrl, token, {
      name: buildWorkbookPackageName(title),
      type: 'application/zip',
      buffer: zipBuffer,
    });

    const assetUploads = [];
    for (let index = 0; index < images.length; index += 1) {
      const parsed = parseDataUrlFile(images[index], `cover-${index + 1}.png`);
      const upload = await uploadFileToHub(apiBaseUrl, token, parsed);
      assetUploads.push({
        kind: 'IMAGE',
        url: String(upload.url || '').trim(),
        sortOrder: index,
      });
    }

    const version = new Date().toISOString().slice(0, 10);
    const solutionResponse = await fetch(`${apiBaseUrl}/api/solutions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title,
        shortDescription: createShortDescription(description),
        fullDescription: description,
        type: 'WORKBOOK',
        tags,
        namespace,
        ownerNamespace: namespace,
        assets: assetUploads,
        files: [
          {
            fileKind: 'ZIP',
            fileUrl: String(workbookUpload.url || '').trim(),
            fileSize: Number(workbookUpload.size) || zipBuffer.length,
            version,
          },
        ],
      }),
    });
    const solutionPayload = await solutionResponse.json().catch(() => ({}));
    if (!solutionResponse.ok || !String(solutionPayload && solutionPayload.id).trim()) {
      throw new AppError(
        'hub-submit-failed',
        String(
          solutionPayload && solutionPayload.message
            ? solutionPayload.message
            : 'Failed to create hub submission',
        ),
      );
    }

    if (privateVisibility) {
      return {
        ok: true,
        solutionId: String(solutionPayload.id || ''),
        slug: String(solutionPayload.slug || ''),
        namespace,
        status: String(solutionPayload.status || 'NEW'),
        visibility: 'private',
        dashboardUrl: `${apiBaseUrl.replace(/\/api$/, '')}/dashboard`,
        solutionUrl:
          buildNamespaceSolutionUrl(apiBaseUrl, namespace, 'workbook', solutionPayload.slug || solutionPayload.id) ||
          buildHubSolutionUrl(apiBaseUrl, solutionPayload.id),
        appWorkbookUrl: buildAppMarketplaceWorkbookUrl(solutionPayload.id),
        securityReport,
      };
    }

    const submitResponse = await fetch(
      `${apiBaseUrl}/api/solutions/${encodeURIComponent(solutionPayload.id)}/submit`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );
    const submitPayload = await submitResponse.json().catch(() => ({}));
    if (!submitResponse.ok) {
      throw new AppError(
        'hub-submit-review-failed',
        String(
          submitPayload && submitPayload.message
            ? submitPayload.message
            : 'Failed to submit workbook for hub review',
        ),
      );
    }

    return {
      ok: true,
      solutionId: String(solutionPayload.id || ''),
      slug: String(solutionPayload.slug || ''),
      namespace,
      status: String(submitPayload.status || solutionPayload.status || ''),
      visibility: 'public',
      dashboardUrl: `${apiBaseUrl.replace(/\/api$/, '')}/dashboard`,
      solutionUrl:
        buildNamespaceSolutionUrl(apiBaseUrl, namespace, 'workbook', solutionPayload.slug || solutionPayload.id) ||
        buildHubSolutionUrl(apiBaseUrl, solutionPayload.id),
      appWorkbookUrl: buildAppMarketplaceWorkbookUrl(solutionPayload.id),
      securityReport,
    };
  },

  async 'hub.publishVirtualFormula'(input) {
    check(input, {
      definitionId: String,
      title: String,
      description: String,
      tags: Match.Maybe([String]),
      visibility: Match.Maybe(String),
      forMeOnly: Match.Maybe(Boolean),
      policy: Match.Maybe(Object),
      images: Match.Maybe([
        {
          name: Match.Maybe(String),
          type: Match.Maybe(String),
          dataUrl: String,
        },
      ]),
    });
    const namespace = await requireHubPublishNamespace(this);

    const definitionId = String(input && input.definitionId ? input.definitionId : '').trim();
    const title = String(input && input.title ? input.title : '').trim();
    const description = String(
      input && input.description ? input.description : '',
    ).trim();
    const tags = normalizeTagList(input && input.tags);
    const images = Array.isArray(input && input.images) ? input.images : [];

    if (!definitionId) {
      throw new AppError('virtual-formula-not-found', 'Virtual formula definition id is required');
    }
    if (title.length < 3) {
      throw new AppError('invalid-title', 'Title must be at least 3 characters');
    }
    if (description.length < 20) {
      throw new AppError(
        'invalid-description',
        'Description must be at least 20 characters',
      );
    }

    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }

    const token = await loginToHub(apiBaseUrl, settings, this);
    const pkg = await invokeMethod('virtualFormulas.exportDefinition', definitionId);
    if (!pkg || typeof pkg !== 'object') {
      throw new AppError(
        'virtual-formula-not-found',
        'Virtual formula definition could not be exported',
      );
    }
    return publishVirtualFormulaPackageToHub(apiBaseUrl, token, pkg, {
      title,
      description,
      tags,
      images,
      namespace,
      visibility: input && input.visibility,
      forMeOnly: input && input.forMeOnly === true,
      policy: input && input.policy,
    });
  },

  async 'hub.publishVirtualFormulaPackage'(input) {
    check(input, {
      package: Object,
      title: String,
      description: String,
      tags: Match.Maybe([String]),
      visibility: Match.Maybe(String),
      forMeOnly: Match.Maybe(Boolean),
      policy: Match.Maybe(Object),
      images: Match.Maybe([
        {
          name: Match.Maybe(String),
          type: Match.Maybe(String),
          dataUrl: String,
        },
      ]),
    });
    const namespace = await requireHubPublishNamespace(this);

    const title = String(input && input.title ? input.title : '').trim();
    const description = String(
      input && input.description ? input.description : '',
    ).trim();
    const tags = normalizeTagList(input && input.tags);
    const images = Array.isArray(input && input.images) ? input.images : [];
    if (title.length < 3) {
      throw new AppError('invalid-title', 'Title must be at least 3 characters');
    }
    if (description.length < 20) {
      throw new AppError(
        'invalid-description',
        'Description must be at least 20 characters',
      );
    }

    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }
    const token = await loginToHub(apiBaseUrl, settings, this);
    return publishVirtualFormulaPackageToHub(apiBaseUrl, token, input.package || {}, {
      title,
      description,
      tags,
      images,
      namespace,
      visibility: input && input.visibility,
      forMeOnly: input && input.forMeOnly === true,
      policy: input && input.policy,
    });
  },

  async 'hub.publishChannelPackage'(input) {
    check(input, {
      package: Object,
      title: String,
      description: String,
      tags: Match.Maybe([String]),
      visibility: Match.Maybe(String),
      forMeOnly: Match.Maybe(Boolean),
      images: Match.Maybe([
        {
          name: Match.Maybe(String),
          type: Match.Maybe(String),
          dataUrl: String,
        },
      ]),
    });
    assertHubPublishAuthenticated(this);
    const title = String(input && input.title ? input.title : '').trim();
    const description = String(input && input.description ? input.description : '').trim();
    const tags = normalizeTagList(input && input.tags);
    const images = Array.isArray(input && input.images) ? input.images : [];
    if (title.length < 3) {
      throw new AppError('invalid-title', 'Title must be at least 3 characters');
    }
    if (description.length < 20) {
      throw new AppError(
        'invalid-description',
        'Description must be at least 20 characters',
      );
    }
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }
    const token = await loginToHub(apiBaseUrl, settings, this);
    return publishChannelPackageToHub(apiBaseUrl, token, input.package || {}, {
      title,
      description,
      tags,
      images,
      visibility: input && input.visibility,
      forMeOnly: input && input.forMeOnly === true,
    });
  },

  async 'hub.publishChannelBlueprint'(input) {
    check(input, {
      providerId: String,
      title: String,
      description: String,
      tags: Match.Maybe([String]),
      visibility: Match.Maybe(String),
      forMeOnly: Match.Maybe(Boolean),
      images: Match.Maybe([
        {
          name: Match.Maybe(String),
          type: Match.Maybe(String),
          dataUrl: String,
        },
      ]),
    });
    assertHubPublishAuthenticated(this);
    const title = String(input && input.title ? input.title : '').trim();
    const description = String(input && input.description ? input.description : '').trim();
    const tags = normalizeTagList(input && input.tags);
    const images = Array.isArray(input && input.images) ? input.images : [];
    if (title.length < 3) {
      throw new AppError('invalid-title', 'Title must be at least 3 characters');
    }
    if (description.length < 20) {
      throw new AppError(
        'invalid-description',
        'Description must be at least 20 characters',
      );
    }
    const settings = await getHubPublishSettings(this);
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }
    const token = await loginToHub(apiBaseUrl, settings, this);
    const pkg = await invokeMethod('channelPackages.exportBlueprintPackage', input.providerId);
    return publishChannelPackageToHub(apiBaseUrl, token, pkg, {
      title,
      description,
      tags,
      images,
      visibility: input && input.visibility,
      forMeOnly: input && input.forMeOnly === true,
    });
  },
});
