import JSZip from 'jszip';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods, invokeMethod } from '../../../lib/rpc.js';
import { getHubPublishSettings } from '../settings/index.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';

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

async function loginToHub(apiBaseUrl, settings) {
  const token = String(settings && settings.token ? settings.token : '').trim();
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
      'Hub username/password or bearer token must be configured in Settings',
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

async function fetchJson(url, options = {}, errorType = 'hub-request-failed') {
  const response = await fetch(url, options);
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

async function publishVirtualFormulaPackageToHub(apiBaseUrl, token, pkg, publishInput) {
  const title = String(publishInput.title || '').trim();
  const description = String(publishInput.description || '').trim();
  const images = Array.isArray(publishInput.images) ? publishInput.images : [];
  const hubTags = buildVirtualFormulaHubTags(publishInput.tags, pkg);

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
    status: String(submitPayload.status || solutionPayload.status || ''),
    dashboardUrl: `${apiBaseUrl.replace(/\/api$/, '')}/dashboard`,
    packageId: String(pkg && pkg.manifest && pkg.manifest.id ? pkg.manifest.id : ''),
  };
}

registerMethods({
  async 'hub.listMarketplaceWorkbooks'(searchQuery) {
    check(searchQuery, Match.Maybe(String));
    const settings = await getHubPublishSettings();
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
    const settings = await getHubPublishSettings();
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

  async 'hub.importMarketplaceWorkbook'(solution) {
    check(solution, {
      id: String,
      slug: String,
      title: String,
    });

    const settings = await getHubPublishSettings();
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
    );
    const fileUrl = buildAbsoluteHubUrl(apiBaseUrl, downloadPayload && downloadPayload.url);
    if (!fileUrl) {
      throw new AppError(
        'hub-import-missing-file',
        'Hub did not return a downloadable workbook package',
      );
    }

    const response = await fetch(fileUrl);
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
    const sheetId = await invokeMethod('sheets.create', nextName);
    await invokeMethod('sheets.saveWorkbook', sheetId, workbook);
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
    const settings = await getHubPublishSettings();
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

    const response = await fetch(fileUrl);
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
      };
    }

    return invokeMethod('virtualFormulas.installPackage', {
      package: preview.package,
      publishState,
      ownerId: String(input.ownerId || '').trim(),
      bindingEntries: Array.isArray(input.bindingEntries) ? input.bindingEntries : [],
      configurableCellOverrides: Array.isArray(input.configurableCellOverrides)
        ? input.configurableCellOverrides
        : [],
      allowPendingBindings: input.allowPendingBindings === true,
    });
  },

  async 'hub.publishWorkbook'(input) {
    check(input, {
      sheetId: String,
      title: String,
      description: String,
      tags: Match.Maybe([String]),
      images: Match.Maybe([
        {
          name: Match.Maybe(String),
          type: Match.Maybe(String),
          dataUrl: String,
        },
      ]),
    });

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

    const settings = await getHubPublishSettings();
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }

    const token = await loginToHub(apiBaseUrl, settings);
    const sheetData = await invokeMethod('sheets.one', String(input.sheetId || ''));
    if (!sheetData) {
      throw new AppError('not-found', 'Workbook not found');
    }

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
      status: String(submitPayload.status || solutionPayload.status || ''),
      dashboardUrl: `${apiBaseUrl.replace(/\/api$/, '')}/dashboard`,
    };
  },

  async 'hub.publishVirtualFormula'(input) {
    check(input, {
      definitionId: String,
      title: String,
      description: String,
      tags: Match.Maybe([String]),
      images: Match.Maybe([
        {
          name: Match.Maybe(String),
          type: Match.Maybe(String),
          dataUrl: String,
        },
      ]),
    });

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

    const settings = await getHubPublishSettings();
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }

    const token = await loginToHub(apiBaseUrl, settings);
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
    });
  },

  async 'hub.publishVirtualFormulaPackage'(input) {
    check(input, {
      package: Object,
      title: String,
      description: String,
      tags: Match.Maybe([String]),
      images: Match.Maybe([
        {
          name: Match.Maybe(String),
          type: Match.Maybe(String),
          dataUrl: String,
        },
      ]),
    });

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

    const settings = await getHubPublishSettings();
    const apiBaseUrl = normalizeApiBaseUrl(settings && settings.apiBaseUrl);
    if (!apiBaseUrl) {
      throw new AppError(
        'hub-config-missing',
        'Hub API base URL must be configured in Settings',
      );
    }
    const token = await loginToHub(apiBaseUrl, settings);
    return publishVirtualFormulaPackageToHub(apiBaseUrl, token, input.package || {}, {
      title,
      description,
      tags,
      images,
    });
  },
});
