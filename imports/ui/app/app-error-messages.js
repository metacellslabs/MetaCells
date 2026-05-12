import { isTauriDesktopApp } from '../metacell/runtime/browser-runtime.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function collectErrorText(input) {
  if (input instanceof Error) {
    return [
      normalizeText(input.reason),
      normalizeText(input.message),
      normalizeText(input.error),
    ]
      .filter(Boolean)
      .join(' ');
  }
  if (input && typeof input === 'object') {
    return [
      normalizeText(input.reason),
      normalizeText(input.message),
      normalizeText(input.error),
      normalizeText(input.errorType),
      normalizeText(input.statusText),
    ]
      .filter(Boolean)
      .join(' ');
  }
  return normalizeText(input);
}

function looksLikeAiProviderApiKeyError(text) {
  const lower = text.toLowerCase();
  return (
    lower.includes("didn't provide an api key") ||
    lower.includes('did not provide an api key') ||
    lower.includes('no api key') ||
    lower.includes('missing api key') ||
    lower.includes('incorrect api key') ||
    lower.includes('invalid api key') ||
    lower.includes('authorization header using bearer') ||
    lower.includes('bearer your_key') ||
    lower.includes('401') && lower.includes('api key')
  );
}

function looksLikeStripeNotConfigured(text) {
  const lower = text.toLowerCase();
  return (
    lower.includes('stripe top-up is not configured') ||
    lower.includes('stripe') && lower.includes('not configured')
  );
}

function looksLikeBillingBalanceError(text) {
  const lower = text.toLowerCase();
  return (
    lower.includes('billing-insufficient-balance') ||
    lower.includes('top up your metacells balance') ||
    lower.includes('/billing/top-up') ||
    lower.includes('balance low')
  );
}

function looksLikeAuthError(text, input) {
  const lower = text.toLowerCase();
  const statusCode = Number(input && typeof input === 'object' ? input.statusCode : 0) || 0;
  return (
    statusCode === 401 ||
    lower.includes('http 401') ||
    lower.includes('[401]') ||
    lower.includes('sign in') ||
    lower.includes('auth required') ||
    lower.includes('unauthorized')
  );
}

function looksLikeNetworkError(text) {
  const lower = text.toLowerCase();
  return (
    lower.includes('failed to fetch') ||
    lower.includes('fetch failed') ||
    lower.includes('network request failed') ||
    lower.includes('networkerror') ||
    lower.includes('server-unavailable') ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable') ||
    lower.includes('gateway timeout')
  );
}

function looksLikeSuccessMessage(text) {
  const lower = text.toLowerCase();
  return (
    lower === 'provider connection ok' ||
    lower.includes(' connection ok') ||
    lower.includes('saved') ||
    lower.includes('success') ||
    lower.includes('started') ||
    lower.includes('installed')
  );
}

function buildFallbackBody(text) {
  const cleanText = normalizeText(text);
  if (!cleanText) {
    return 'The action could not be completed. Try again, and if it repeats, open Help or contact the workspace owner.';
  }
  if (cleanText.length > 180) {
    return 'The action could not be completed. The technical details were hidden to keep this screen readable. Try again, and if it repeats, send a debug ticket from the affected workbook cell or contact the workspace owner.';
  }
  return cleanText;
}

export function humanizeAppError(input, options = {}) {
  const text = collectErrorText(input);
  const source = normalizeText(options.source);

  if (source === 'alert' && looksLikeSuccessMessage(text)) {
    return {
      tone: 'success',
      title: 'Done',
      body: text || 'The action completed.',
      technicalText: '',
    };
  }

  if (looksLikeAiProviderApiKeyError(text)) {
    return {
      tone: 'error',
      title: 'AI provider key is missing',
      body:
        'The selected AI provider rejected the request because it did not receive a valid API key. Open Settings > AI Providers, select the provider you use, paste the API key, run Test, then save or set it active.',
      actionLabel: 'Open AI Providers',
      actionHref: '/settings?tab=ai',
      technicalText: text,
    };
  }

  if (looksLikeStripeNotConfigured(text)) {
    if (isTauriDesktopApp()) {
      return {
        tone: 'error',
        title: 'AI provider setup needed',
        body:
          'Desktop uses your own AI provider keys. Open Settings > AI Providers, add the provider key you want to use, run Test, then save it.',
        actionLabel: 'Open AI Providers',
        actionHref: '/settings?tab=ai',
        technicalText: text,
      };
    }
    return {
      tone: 'error',
      title: 'Payments are not ready',
      body:
        'Stripe is not configured for this app server yet. Ask the workspace owner to set STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, and BILLING_PUBLIC_RETURN_BASE_URL, then restart the app.',
      actionLabel: 'Open Billing',
      actionHref: '/billing/top-up',
      technicalText: text,
    };
  }

  if (looksLikeBillingBalanceError(text) && isTauriDesktopApp()) {
    return {
      tone: 'error',
      title: 'AI provider setup needed',
      body:
        'Desktop does not use MetaCells prepaid billing. Open Settings > AI Providers and configure your own provider key.',
      actionLabel: 'Open AI Providers',
      actionHref: '/settings?tab=ai',
      technicalText: text,
    };
  }

  if (looksLikeAuthError(text, input)) {
    return {
      tone: 'error',
      title: 'Sign in again',
      body:
        'Your session could not be used for this action. Sign in again, then repeat what you were doing.',
      actionLabel: 'Sign in',
      actionHref: '/api/auth/google/start',
      technicalText: text,
    };
  }

  if (looksLikeNetworkError(text)) {
    return {
      tone: 'error',
      title: 'Connection problem',
      body:
        'MetaCells could not reach the app server. Check your internet connection, reload the page, and try the action again.',
      actionLabel: 'Reload page',
      action: 'reload',
      technicalText: text,
    };
  }

  if (source === 'uncaught-error' || source === 'unhandled-rejection') {
    return {
      tone: 'error',
      title: 'Something went wrong',
      body:
        'The app hit an unexpected problem while running this screen. Reload the page and try again. If it repeats in a workbook, use the cell debug ticket from the affected cell.',
      actionLabel: 'Reload page',
      action: 'reload',
      technicalText: text,
    };
  }

  return {
    tone: 'error',
    title: 'Action could not finish',
    body: buildFallbackBody(text),
    technicalText: text,
  };
}
