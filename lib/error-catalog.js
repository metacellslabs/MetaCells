export const ERROR_GROUPS = Object.freeze({
  CONFIGURATION: 'configuration',
  AUTHENTICATION: 'authentication',
  AUTHORIZATION: 'authorization',
  USER_INPUT: 'user-input',
  PROVIDER_NETWORK: 'provider-network',
  FILES_ARTIFACTS: 'files-artifacts',
  WORKBOOK_RUNTIME: 'workbook-runtime',
  INTERNAL_RUNTIME: 'internal-runtime',
  FALLBACK_LEGACY: 'fallback-legacy',
});

export const ERROR_CODES = Object.freeze({
  REQUIRED_SETTING_MISSING: 'E101',
  CHANNEL_PACKAGE_INVALID: 'E102',
  PROVIDER_PACKAGE_INVALID: 'E103',
  PROVIDER_NOT_FOUND: 'E104',
  CHANNEL_CONNECTOR_NOT_FOUND: 'E105',
  CHANNEL_NOT_CONFIGURED: 'E106',
  PUBLIC_BASE_URL_MISSING: 'E107',
  AUTH_SECRET_MISSING: 'E108',

  OAUTH_CLIENT_NOT_CONFIGURED: 'E201',
  OAUTH_SESSION_EXPIRED: 'E202',
  OAUTH_TOKEN_MISSING: 'E203',
  AUTH_TOKEN_INVALID_OR_EXPIRED: 'E204',
  SIGN_IN_REQUIRED: 'E205',
  PROVIDER_AUTH_FAILED: 'E206',

  PERMISSION_DENIED: 'E301',
  PROVIDER_SCOPE_MISSING: 'E302',

  INVALID_REQUEST: 'E400',
  SEND_RECIPIENT_MISSING: 'E401',
  SEND_BODY_MISSING: 'E402',
  CHANNEL_ATTACHMENTS_UNSUPPORTED: 'E403',
  INVALID_URL: 'E404',
  INVALID_MODEL: 'E405',
  INVALID_NAME_OR_TITLE: 'E406',
  INVALID_CELL: 'E407',
  SCHEDULE_TARGET_INVALID: 'E408',
  FORMULA_ARGUMENT_INVALID: 'E409',
  MEDIA_INPUT_INVALID: 'E410',
  PUSH_INPUT_INVALID: 'E411',

  PROVIDER_REQUEST_FAILED: 'E501',
  PROVIDER_RATE_LIMITED: 'E502',
  CHANNEL_TEST_FAILED: 'E503',
  PROVIDER_TOKEN_EXCHANGE_FAILED: 'E504',
  CHANNEL_PACKAGE_UNAVAILABLE: 'E505',

  FILE_TOO_LARGE: 'E601',
  FILE_MISSING: 'E602',
  FILE_EMPTY: 'E603',
  FILE_PATH_INVALID: 'E604',
  ATTACHMENT_BINARY_MISSING: 'E605',
  FILE_CONVERSION_FAILED: 'E606',

  WORKBOOK_NOT_FOUND: 'E701',
  CHANNEL_FORMULA_UNSUPPORTED: 'E702',
  WORKBOOK_CONFLICT: 'E703',
  RESOURCE_NOT_FOUND: 'E704',
  JOB_NOT_FOUND: 'E705',
  SCHEDULE_NOT_FOUND: 'E706',
  VIRTUAL_FORMULA_NOT_FOUND: 'E711',
  VIRTUAL_FORMULA_RUN_NOT_FOUND: 'E712',
  VIRTUAL_FORMULA_STEP_NOT_FOUND: 'E713',
  VIRTUAL_FORMULA_WATCHER_NOT_FOUND: 'E714',
  VIRTUAL_FORMULA_WATCHER_INACTIVE: 'E715',

  INTERNAL_PACKAGE_MISSING: 'E801',
  DEFINITION_INVALID: 'E802',
  PACKAGE_NOT_FOUND: 'E803',
  METHOD_UNAVAILABLE: 'E804',
  INTERNAL_INVARIANT_FAILED: 'E805',
  DATABASE_UNAVAILABLE: 'E806',
  SECURE_RANDOM_UNAVAILABLE: 'E807',

  UNKNOWN: 'E901',
});

export const ERROR_DEFINITIONS = Object.freeze({
  [ERROR_CODES.REQUIRED_SETTING_MISSING]: {
    group: ERROR_GROUPS.CONFIGURATION,
    owner: 'settings',
    technicalDescription:
      'A required channel, provider, auth, or integration setting is empty after defaults were applied.',
    userTitle: 'Setup is incomplete',
    userMessage: 'Fill in the missing setting, then try again.',
    userAction: 'Open settings',
    retryable: false,
  },
  [ERROR_CODES.CHANNEL_PACKAGE_INVALID]: {
    group: ERROR_GROUPS.CONFIGURATION,
    owner: 'channels',
    technicalDescription: 'A channel package payload or installed package record is malformed.',
    userTitle: 'Channel package cannot be used',
    userMessage: 'Choose a valid channel package or reinstall it from Hub.',
    userAction: 'Reinstall channel package',
    retryable: false,
  },
  [ERROR_CODES.PROVIDER_PACKAGE_INVALID]: {
    group: ERROR_GROUPS.CONFIGURATION,
    owner: 'providers',
    technicalDescription: 'An AI provider package payload or installed package record is malformed.',
    userTitle: 'Provider package cannot be used',
    userMessage: 'Choose a valid provider package or reinstall it from Hub.',
    userAction: 'Reinstall provider package',
    retryable: false,
  },
  [ERROR_CODES.PROVIDER_NOT_FOUND]: {
    group: ERROR_GROUPS.CONFIGURATION,
    owner: 'providers',
    technicalDescription: 'The requested AI provider definition or configured provider was not found.',
    userTitle: 'Provider is not available',
    userMessage: 'Select an installed provider or add the provider in settings.',
    userAction: 'Open provider settings',
    retryable: false,
  },
  [ERROR_CODES.CHANNEL_CONNECTOR_NOT_FOUND]: {
    group: ERROR_GROUPS.CONFIGURATION,
    owner: 'channels',
    technicalDescription: 'The requested channel connector definition is not registered.',
    userTitle: 'Channel type is not available',
    userMessage: 'Install or update this channel type, then try again.',
    userAction: 'Open channel settings',
    retryable: false,
  },
  [ERROR_CODES.CHANNEL_NOT_CONFIGURED]: {
    group: ERROR_GROUPS.CONFIGURATION,
    owner: 'channels',
    technicalDescription: 'The requested channel instance is missing, disabled, or cannot be resolved.',
    userTitle: 'Channel is not connected',
    userMessage: 'Connect this channel or choose another channel, then try again.',
    userAction: 'Open channel settings',
    retryable: false,
  },
  [ERROR_CODES.PUBLIC_BASE_URL_MISSING]: {
    group: ERROR_GROUPS.CONFIGURATION,
    owner: 'runtime',
    technicalDescription: 'The public app or backend URL required for OAuth redirects is not configured.',
    userTitle: 'Public URL is missing',
    userMessage: 'Ask an admin to set the public app URL, then start the connection again.',
    userAction: 'Contact admin',
    retryable: false,
  },
  [ERROR_CODES.AUTH_SECRET_MISSING]: {
    group: ERROR_GROUPS.CONFIGURATION,
    owner: 'auth',
    technicalDescription: 'The server auth secret is missing, so tokens cannot be issued or verified safely.',
    userTitle: 'Sign-in is not configured',
    userMessage: 'Ask an admin to finish authentication setup.',
    userAction: 'Contact admin',
    retryable: false,
  },
  [ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED]: {
    group: ERROR_GROUPS.AUTHENTICATION,
    owner: 'oauth',
    technicalDescription: 'The OAuth client id, secret, app id, app secret, or provider OAuth settings are missing.',
    userTitle: 'Connection setup is incomplete',
    userMessage: 'Ask an admin to finish OAuth setup for this provider.',
    userAction: 'Contact admin',
    retryable: false,
  },
  [ERROR_CODES.OAUTH_SESSION_EXPIRED]: {
    group: ERROR_GROUPS.AUTHENTICATION,
    owner: 'oauth',
    technicalDescription: 'The OAuth callback state was missing, invalid, or already consumed.',
    userTitle: 'Connection session expired',
    userMessage: 'Start the connection again. The previous sign-in session expired.',
    userAction: 'Connect again',
    retryable: true,
  },
  [ERROR_CODES.OAUTH_TOKEN_MISSING]: {
    group: ERROR_GROUPS.AUTHENTICATION,
    owner: 'oauth',
    technicalDescription:
      'A required access token, refresh token, token exchange response, or bearer-store resource is missing.',
    userTitle: 'Channel needs to be reconnected',
    userMessage: 'Reconnect this channel so MetaCells can get a fresh access token.',
    userAction: 'Reconnect channel',
    retryable: false,
  },
  [ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED]: {
    group: ERROR_GROUPS.AUTHENTICATION,
    owner: 'auth',
    technicalDescription: 'A MetaCells auth token is malformed, has an invalid signature, or is expired.',
    userTitle: 'Sign in again',
    userMessage: 'Your session is no longer valid. Sign in again and retry the action.',
    userAction: 'Sign in',
    retryable: false,
  },
  [ERROR_CODES.SIGN_IN_REQUIRED]: {
    group: ERROR_GROUPS.AUTHENTICATION,
    owner: 'auth',
    technicalDescription: 'The action requires an authenticated user, but no valid user context was available.',
    userTitle: 'Sign in required',
    userMessage: 'Sign in, then try the action again.',
    userAction: 'Sign in',
    retryable: false,
  },
  [ERROR_CODES.PROVIDER_AUTH_FAILED]: {
    group: ERROR_GROUPS.AUTHENTICATION,
    owner: 'auth',
    technicalDescription: 'Provider authentication failed during sign-in, OAuth, or token refresh.',
    userTitle: 'Authentication failed',
    userMessage: 'Try signing in again. If it still fails, choose another account or contact an admin.',
    userAction: 'Sign in again',
    retryable: true,
  },
  [ERROR_CODES.PERMISSION_DENIED]: {
    group: ERROR_GROUPS.AUTHORIZATION,
    owner: 'security',
    technicalDescription: 'The current actor is not allowed to read, update, resolve, or access the requested resource.',
    userTitle: 'You do not have access',
    userMessage: 'Ask for access or switch to an account that has permission.',
    userAction: 'Request access',
    retryable: false,
  },
  [ERROR_CODES.PROVIDER_SCOPE_MISSING]: {
    group: ERROR_GROUPS.AUTHORIZATION,
    owner: 'oauth',
    technicalDescription: 'The connected provider account did not grant a required OAuth scope or permission.',
    userTitle: 'Permission is missing',
    userMessage: 'Reconnect and approve the requested permissions, or choose an account with access.',
    userAction: 'Reconnect channel',
    retryable: false,
  },
  [ERROR_CODES.INVALID_REQUEST]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'api',
    technicalDescription: 'The request shape, payload, id, or action is invalid for the called method.',
    userTitle: 'Check the request',
    userMessage: 'Update the request details, then try again.',
    userAction: 'Edit request',
    retryable: false,
  },
  [ERROR_CODES.SEND_RECIPIENT_MISSING]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'channels',
    technicalDescription: 'A send action was requested without any recipient or provider destination.',
    userTitle: 'Add a recipient',
    userMessage: 'Add at least one recipient, then send the message again.',
    userAction: 'Edit recipients',
    retryable: false,
  },
  [ERROR_CODES.SEND_BODY_MISSING]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'channels',
    technicalDescription: 'A send or post action was requested without required message text/body/title.',
    userTitle: 'Add a message',
    userMessage: 'Write the message text, then send it again.',
    userAction: 'Edit message',
    retryable: false,
  },
  [ERROR_CODES.CHANNEL_ATTACHMENTS_UNSUPPORTED]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'channels',
    technicalDescription: 'The selected channel action does not currently support workbook attachments.',
    userTitle: 'Attachments are not supported here',
    userMessage: 'Remove attachments for this channel, then send again.',
    userAction: 'Remove attachments',
    retryable: false,
  },
  [ERROR_CODES.INVALID_URL]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'api',
    technicalDescription: 'A URL, local path, callback URL, or provider URL is empty or invalid.',
    userTitle: 'Check the URL',
    userMessage: 'Enter a valid URL, then try again.',
    userAction: 'Edit URL',
    retryable: false,
  },
  [ERROR_CODES.INVALID_MODEL]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'ai',
    technicalDescription: 'The AI provider model name or model selection is missing or invalid.',
    userTitle: 'Choose a model',
    userMessage: 'Select a valid model in provider settings, then try again.',
    userAction: 'Open provider settings',
    retryable: false,
  },
  [ERROR_CODES.INVALID_NAME_OR_TITLE]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'api',
    technicalDescription: 'A required user-visible name, title, label, or package id is missing or invalid.',
    userTitle: 'Check the name',
    userMessage: 'Enter a valid name or title, then try again.',
    userAction: 'Edit name',
    retryable: false,
  },
  [ERROR_CODES.INVALID_CELL]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'sheets',
    technicalDescription: 'A cell address, range, sheet id, or cell reference is missing or invalid.',
    userTitle: 'Check the cell reference',
    userMessage: 'Use a valid cell or range, then try again.',
    userAction: 'Edit cell reference',
    retryable: false,
  },
  [ERROR_CODES.SCHEDULE_TARGET_INVALID]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'schedules',
    technicalDescription: 'A scheduled invocation target is missing, incomplete, or unsupported.',
    userTitle: 'Check the schedule target',
    userMessage: 'Choose a valid cell or formula target for the schedule.',
    userAction: 'Edit schedule',
    retryable: false,
  },
  [ERROR_CODES.FORMULA_ARGUMENT_INVALID]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'formula-engine',
    technicalDescription: 'A formula argument is missing, invalid, or not supported by the formula implementation.',
    userTitle: 'Check the formula',
    userMessage: 'Update the formula inputs, then run it again.',
    userAction: 'Edit formula',
    retryable: false,
  },
  [ERROR_CODES.MEDIA_INPUT_INVALID]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'media',
    technicalDescription: 'A media formula or channel publish action received an invalid media attachment or URL.',
    userTitle: 'Check the media input',
    userMessage: 'Choose a valid image, video, or media URL, then try again.',
    userAction: 'Choose media',
    retryable: false,
  },
  [ERROR_CODES.PUSH_INPUT_INVALID]: {
    group: ERROR_GROUPS.USER_INPUT,
    owner: 'push',
    technicalDescription: 'Push registration or delivery input is missing or has an unsupported platform/provider.',
    userTitle: 'Check push notification settings',
    userMessage: 'Use a supported device platform and try registering notifications again.',
    userAction: 'Check device settings',
    retryable: false,
  },
  [ERROR_CODES.PROVIDER_REQUEST_FAILED]: {
    group: ERROR_GROUPS.PROVIDER_NETWORK,
    owner: 'providers',
    technicalDescription: 'A provider API request, webhook, polling request, or network call failed.',
    userTitle: 'Provider did not respond',
    userMessage: 'Try again in a moment. The provider request did not complete.',
    userAction: 'Try again',
    retryable: true,
  },
  [ERROR_CODES.PROVIDER_RATE_LIMITED]: {
    group: ERROR_GROUPS.PROVIDER_NETWORK,
    owner: 'providers',
    technicalDescription: 'A provider API returned a rate-limit response or equivalent throttling error.',
    userTitle: 'Provider is limiting requests',
    userMessage: 'Wait a few minutes and try again.',
    userAction: 'Try later',
    retryable: true,
  },
  [ERROR_CODES.CHANNEL_TEST_FAILED]: {
    group: ERROR_GROUPS.PROVIDER_NETWORK,
    owner: 'channels',
    technicalDescription: 'A channel connection test failed after handler validation or provider checks.',
    userTitle: 'Channel test failed',
    userMessage: 'Check the channel settings, then test the connection again.',
    userAction: 'Test again',
    retryable: true,
  },
  [ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED]: {
    group: ERROR_GROUPS.PROVIDER_NETWORK,
    owner: 'oauth',
    technicalDescription: 'A provider OAuth token exchange or refresh request failed.',
    userTitle: 'Provider authorization failed',
    userMessage: 'Reconnect this channel. The provider did not return a usable authorization token.',
    userAction: 'Reconnect channel',
    retryable: true,
  },
  [ERROR_CODES.CHANNEL_PACKAGE_UNAVAILABLE]: {
    group: ERROR_GROUPS.PROVIDER_NETWORK,
    owner: 'channels',
    technicalDescription: 'An optional channel package or provider SDK is not installed in this build.',
    userTitle: 'Channel package is not installed',
    userMessage: 'Install this channel package, then try again.',
    userAction: 'Install package',
    retryable: false,
  },
  [ERROR_CODES.FILE_TOO_LARGE]: {
    group: ERROR_GROUPS.FILES_ARTIFACTS,
    owner: 'files',
    technicalDescription: 'An uploaded, selected, or fetched file exceeds the configured size limit.',
    userTitle: 'File is too large',
    userMessage: 'Use a smaller file and try again.',
    userAction: 'Choose smaller file',
    retryable: false,
  },
  [ERROR_CODES.FILE_MISSING]: {
    group: ERROR_GROUPS.FILES_ARTIFACTS,
    owner: 'files',
    technicalDescription: 'A referenced file, artifact, binary artifact, or attachment record was not found.',
    userTitle: 'File is missing',
    userMessage: 'Re-upload or choose the file again.',
    userAction: 'Choose file again',
    retryable: false,
  },
  [ERROR_CODES.FILE_EMPTY]: {
    group: ERROR_GROUPS.FILES_ARTIFACTS,
    owner: 'files',
    technicalDescription: 'An uploaded or attached file has no content.',
    userTitle: 'File is empty',
    userMessage: 'Choose a file with content and try again.',
    userAction: 'Choose another file',
    retryable: false,
  },
  [ERROR_CODES.FILE_PATH_INVALID]: {
    group: ERROR_GROUPS.FILES_ARTIFACTS,
    owner: 'files',
    technicalDescription: 'A local file path or file URL is empty, malformed, or does not point to a file.',
    userTitle: 'File path is invalid',
    userMessage: 'Choose a valid file and try again.',
    userAction: 'Choose file',
    retryable: false,
  },
  [ERROR_CODES.ATTACHMENT_BINARY_MISSING]: {
    group: ERROR_GROUPS.FILES_ARTIFACTS,
    owner: 'attachments',
    technicalDescription: 'An attachment action required binary artifact data that was missing or unreadable.',
    userTitle: 'Attachment is not available',
    userMessage: 'Re-upload or choose the attachment again.',
    userAction: 'Choose attachment',
    retryable: false,
  },
  [ERROR_CODES.FILE_CONVERSION_FAILED]: {
    group: ERROR_GROUPS.FILES_ARTIFACTS,
    owner: 'files',
    technicalDescription: 'A file conversion, text extraction, or media conversion step failed.',
    userTitle: 'File could not be converted',
    userMessage: 'Try another file format or upload the file again.',
    userAction: 'Choose another file',
    retryable: false,
  },
  [ERROR_CODES.WORKBOOK_NOT_FOUND]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'sheets',
    technicalDescription: 'A workbook or sheet document id could not be resolved.',
    userTitle: 'Workbook was not found',
    userMessage: 'Open an existing workbook and try again.',
    userAction: 'Open workbook',
    retryable: false,
  },
  [ERROR_CODES.CHANNEL_FORMULA_UNSUPPORTED]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'channels',
    technicalDescription: 'A channel formula invocation is missing connector data or requested an unsupported kind.',
    userTitle: 'Formula action is not supported',
    userMessage: 'Use a supported formula action for this channel.',
    userAction: 'Edit formula',
    retryable: false,
  },
  [ERROR_CODES.WORKBOOK_CONFLICT]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'sheets',
    technicalDescription: 'The workbook changed while the client or server was saving or computing changes.',
    userTitle: 'Workbook changed',
    userMessage: 'Refresh the workbook, review the latest changes, and try again.',
    userAction: 'Refresh workbook',
    retryable: true,
  },
  [ERROR_CODES.RESOURCE_NOT_FOUND]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'api',
    technicalDescription: 'The requested resource id could not be found.',
    userTitle: 'Item was not found',
    userMessage: 'Open an existing item and try again.',
    userAction: 'Go back',
    retryable: false,
  },
  [ERROR_CODES.JOB_NOT_FOUND]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'jobs',
    technicalDescription: 'A job id could not be resolved in the runtime job store.',
    userTitle: 'Run was not found',
    userMessage: 'Start the run again.',
    userAction: 'Run again',
    retryable: false,
  },
  [ERROR_CODES.SCHEDULE_NOT_FOUND]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'schedules',
    technicalDescription: 'A scheduled invocation id could not be resolved.',
    userTitle: 'Schedule was not found',
    userMessage: 'Create the schedule again from the formula or schedule settings.',
    userAction: 'Create schedule',
    retryable: false,
  },
  [ERROR_CODES.VIRTUAL_FORMULA_NOT_FOUND]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'virtual-formulas',
    technicalDescription: 'A virtual formula definition id could not be resolved.',
    userTitle: 'Formula definition was not found',
    userMessage: 'Choose an installed formula definition and try again.',
    userAction: 'Choose formula',
    retryable: false,
  },
  [ERROR_CODES.VIRTUAL_FORMULA_RUN_NOT_FOUND]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'virtual-formulas',
    technicalDescription: 'A virtual formula run id could not be resolved.',
    userTitle: 'Formula run was not found',
    userMessage: 'Run the formula again.',
    userAction: 'Run again',
    retryable: false,
  },
  [ERROR_CODES.VIRTUAL_FORMULA_STEP_NOT_FOUND]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'virtual-formulas',
    technicalDescription: 'A virtual formula step id could not be resolved for the selected run.',
    userTitle: 'Formula step was not found',
    userMessage: 'Run the formula again to rebuild the step history.',
    userAction: 'Run again',
    retryable: false,
  },
  [ERROR_CODES.VIRTUAL_FORMULA_WATCHER_NOT_FOUND]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'virtual-formulas',
    technicalDescription: 'A virtual formula watcher id could not be resolved.',
    userTitle: 'Watcher was not found',
    userMessage: 'Create the watcher again.',
    userAction: 'Create watcher',
    retryable: false,
  },
  [ERROR_CODES.VIRTUAL_FORMULA_WATCHER_INACTIVE]: {
    group: ERROR_GROUPS.WORKBOOK_RUNTIME,
    owner: 'virtual-formulas',
    technicalDescription: 'The selected virtual formula watcher exists but is inactive.',
    userTitle: 'Watcher is inactive',
    userMessage: 'Turn the watcher on, then try again.',
    userAction: 'Enable watcher',
    retryable: false,
  },
  [ERROR_CODES.INTERNAL_PACKAGE_MISSING]: {
    group: ERROR_GROUPS.INTERNAL_RUNTIME,
    owner: 'runtime',
    technicalDescription: 'A required runtime package, SDK, or optional dependency is missing from this build.',
    userTitle: 'Feature is not available',
    userMessage: 'Ask an admin to install or update this feature.',
    userAction: 'Contact admin',
    retryable: false,
  },
  [ERROR_CODES.DEFINITION_INVALID]: {
    group: ERROR_GROUPS.INTERNAL_RUNTIME,
    owner: 'runtime',
    technicalDescription: 'A formula, connector, handler, provider, or tool definition failed startup validation.',
    userTitle: 'Feature is not configured correctly',
    userMessage: 'Ask an admin to update this feature configuration.',
    userAction: 'Contact admin',
    retryable: false,
  },
  [ERROR_CODES.PACKAGE_NOT_FOUND]: {
    group: ERROR_GROUPS.INTERNAL_RUNTIME,
    owner: 'packages',
    technicalDescription: 'An installed package, provider package, or channel package record could not be resolved.',
    userTitle: 'Package was not found',
    userMessage: 'Reinstall the package, then try again.',
    userAction: 'Reinstall package',
    retryable: false,
  },
  [ERROR_CODES.METHOD_UNAVAILABLE]: {
    group: ERROR_GROUPS.INTERNAL_RUNTIME,
    owner: 'runtime',
    technicalDescription: 'A required method, storage adapter, assistant tool, or runtime service is not registered.',
    userTitle: 'Feature is temporarily unavailable',
    userMessage: 'Refresh the app and try again. If it still fails, contact an admin.',
    userAction: 'Refresh app',
    retryable: true,
  },
  [ERROR_CODES.INTERNAL_INVARIANT_FAILED]: {
    group: ERROR_GROUPS.INTERNAL_RUNTIME,
    owner: 'runtime',
    technicalDescription: 'The runtime reached a state that violates an internal invariant.',
    userTitle: 'Something went wrong',
    userMessage: 'Try again. If it still fails, share this error code with support.',
    userAction: 'Try again',
    retryable: true,
  },
  [ERROR_CODES.DATABASE_UNAVAILABLE]: {
    group: ERROR_GROUPS.INTERNAL_RUNTIME,
    owner: 'database',
    technicalDescription: 'A database store or collection was used before the database connection was ready.',
    userTitle: 'Database is not ready',
    userMessage: 'Wait a moment and try again.',
    userAction: 'Try again',
    retryable: true,
  },
  [ERROR_CODES.SECURE_RANDOM_UNAVAILABLE]: {
    group: ERROR_GROUPS.INTERNAL_RUNTIME,
    owner: 'runtime',
    technicalDescription: 'The secure random generator required for ids or tokens is unavailable.',
    userTitle: 'Secure runtime is not available',
    userMessage: 'Restart the app. If it still fails, contact an admin.',
    userAction: 'Restart app',
    retryable: true,
  },
  [ERROR_CODES.UNKNOWN]: {
    group: ERROR_GROUPS.FALLBACK_LEGACY,
    owner: 'runtime',
    technicalDescription: 'The error has not been classified in the catalog yet.',
    userTitle: 'Something went wrong',
    userMessage: 'Try again. If it still fails, share this error code with support.',
    userAction: 'Try again',
    retryable: true,
  },
});

export const LEGACY_ERROR_CODE_ALIASES = Object.freeze({
  'channel-connector-not-found': ERROR_CODES.CHANNEL_CONNECTOR_NOT_FOUND,
  'channel-not-found': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'channel-package-invalid': ERROR_CODES.CHANNEL_PACKAGE_INVALID,
  'channel-package-not-found': ERROR_CODES.PACKAGE_NOT_FOUND,
  'channel-test-failed': ERROR_CODES.CHANNEL_TEST_FAILED,
  conflict: ERROR_CODES.WORKBOOK_CONFLICT,
  'files-empty': ERROR_CODES.FILE_EMPTY,
  'files-invalid-path': ERROR_CODES.FILE_PATH_INVALID,
  'files-missing': ERROR_CODES.FILE_MISSING,
  'files-too-large': ERROR_CODES.FILE_TOO_LARGE,
  forbidden: ERROR_CODES.PERMISSION_DENIED,
  'invalid-cell': ERROR_CODES.INVALID_CELL,
  'invalid-image': ERROR_CODES.MEDIA_INPUT_INVALID,
  'invalid-model': ERROR_CODES.INVALID_MODEL,
  'invalid-name': ERROR_CODES.INVALID_NAME_OR_TITLE,
  'invalid-request': ERROR_CODES.INVALID_REQUEST,
  'invalid-title': ERROR_CODES.INVALID_NAME_OR_TITLE,
  'invalid-url': ERROR_CODES.INVALID_URL,
  'job-not-found': ERROR_CODES.JOB_NOT_FOUND,
  'not-found': ERROR_CODES.RESOURCE_NOT_FOUND,
  'provider-not-found': ERROR_CODES.PROVIDER_NOT_FOUND,
  'provider-package-invalid': ERROR_CODES.PROVIDER_PACKAGE_INVALID,
  'provider-package-not-found': ERROR_CODES.PACKAGE_NOT_FOUND,
  'virtual-formula-not-found': ERROR_CODES.VIRTUAL_FORMULA_NOT_FOUND,
  'virtual-formula-run-not-found': ERROR_CODES.VIRTUAL_FORMULA_RUN_NOT_FOUND,
  'virtual-formula-step-not-found': ERROR_CODES.VIRTUAL_FORMULA_STEP_NOT_FOUND,
  'virtual-formula-watcher-inactive': ERROR_CODES.VIRTUAL_FORMULA_WATCHER_INACTIVE,
  'virtual-formula-watcher-not-found': ERROR_CODES.VIRTUAL_FORMULA_WATCHER_NOT_FOUND,
});

export const RAW_ERROR_MESSAGE_ALIASES = Object.freeze({
  '#SELECT_FILE': ERROR_CODES.FILE_MISSING,
  '#VECTOR_EMBEDDING_MISSING': ERROR_CODES.PROVIDER_REQUEST_FAILED,
  'APPEND target must be a text or AI cell': ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'Artifact binary storage must implement writeBinary() and readBinary()':
    ERROR_CODES.DEFINITION_INVALID,
  'Artifact storage key is required': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'Artifact storage path is required': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'Authenticated user id is required': ERROR_CODES.SIGN_IN_REQUIRED,
  'Authenticated user no longer exists': ERROR_CODES.SIGN_IN_REQUIRED,
  'Base64 encoding is not available in this environment': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'Card provider adapter requires connectorId': ERROR_CODES.DEFINITION_INVALID,
  'Channel formula invocation is missing connectorId': ERROR_CODES.CHANNEL_FORMULA_UNSUPPORTED,
  'Channel handler definition requires an id': ERROR_CODES.DEFINITION_INVALID,
  'Channel id is required': ERROR_CODES.INVALID_REQUEST,
  'Channel id is required for Google Drive OAuth': ERROR_CODES.INVALID_REQUEST,
  'Channel OAuth URL was not returned by the server': ERROR_CODES.OAUTH_SESSION_EXPIRED,
  'Channel search method is unavailable': ERROR_CODES.METHOD_UNAVAILABLE,
  'Channel send method is unavailable': ERROR_CODES.METHOD_UNAVAILABLE,
  'Communication channel not found': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'CONFIRM deferred action must be a formula call': ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'Deferred CONFIRM action did not produce a channel invocation': ERROR_CODES.CHANNEL_FORMULA_UNSUPPORTED,
  'Deferred CONFIRM action must be a supported channel formula': ERROR_CODES.CHANNEL_FORMULA_UNSUPPORTED,
  'Email send requires at least one recipient': ERROR_CODES.SEND_RECIPIENT_MISSING,
  'Facebook API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Facebook OAuth credentials are not configured in the main app environment':
    ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'Facebook OAuth scopes are required': ERROR_CODES.PROVIDER_SCOPE_MISSING,
  'Facebook Page ID is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Facebook Page access token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'Facebook Page access token was not returned for the selected Page':
    ERROR_CODES.OAUTH_TOKEN_MISSING,
  'Facebook send does not support attachments yet': ERROR_CODES.CHANNEL_ATTACHMENTS_UNSUPPORTED,
  'Facebook send requires a message body': ERROR_CODES.SEND_BODY_MISSING,
  'Failed to load auth configuration': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Firebase messaging is not configured': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Formula definition requires a name': ERROR_CODES.DEFINITION_INVALID,
  'GitHub API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'GitHub access token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'GitHub channel requires localRepoPath for push/pull actions': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'GitHub owner is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'GitHub repository is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'GitHub send requires action "pull" or "push"': ERROR_CODES.INVALID_REQUEST,
  'Google Drive API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Google Drive OAuth callback is missing code': ERROR_CODES.OAUTH_SESSION_EXPIRED,
  'Google Drive OAuth credentials are required': ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'Google Drive OAuth scopes are required': ERROR_CODES.PROVIDER_SCOPE_MISSING,
  'Google Drive communication channel is not configured': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'Google Drive communication channel not found': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'Google Drive file id is required': ERROR_CODES.INVALID_REQUEST,
  'Google Drive send requires body text or an attachment': ERROR_CODES.SEND_BODY_MISSING,
  'Google Drive upload base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Google Geocoding API URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Google OAuth token response did not include access_token': ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED,
  'Google account email is missing': ERROR_CODES.PROVIDER_AUTH_FAILED,
  'Google account email is not verified': ERROR_CODES.PROVIDER_AUTH_FAILED,
  'Google auth is not configured': ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'Google Places API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Google Places API key is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'Google Places communication channel is not configured': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'Google Places search query is required': ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'Google token response did not include an access token': ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED,
  'Google user id is missing': ERROR_CODES.PROVIDER_AUTH_FAILED,
  'Hacker News API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'IMAP host is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'IMAP password is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'IMAP username is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'INSTAGRAM_COMMENTS requires a valid post URL': ERROR_CODES.INVALID_URL,
  'INSTAGRAM_COMMENT requires a valid post URL': ERROR_CODES.INVALID_URL,
  'INSTAGRAM_POST attachment must expose a download URL': ERROR_CODES.ATTACHMENT_BINARY_MISSING,
  'INSTAGRAM_POST requires a valid @MEDIA attachment reference': ERROR_CODES.MEDIA_INPUT_INVALID,
  'ImapFlow export is missing': ERROR_CODES.CHANNEL_PACKAGE_UNAVAILABLE,
  'Instagram API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Instagram OAuth scopes are required': ERROR_CODES.PROVIDER_SCOPE_MISSING,
  'Instagram access token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'Instagram access token is required for profile lookup': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'Instagram app ID is required for OAuth connect': ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'Instagram app secret is required for OAuth connect': ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'Instagram channel connector not found': ERROR_CODES.CHANNEL_CONNECTOR_NOT_FOUND,
  'Instagram comment requires mediaId': ERROR_CODES.INVALID_REQUEST,
  'Instagram comment requires text': ERROR_CODES.SEND_BODY_MISSING,
  'Instagram communication channel is not configured': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'Instagram communication channel not found': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'Instagram image publish could not convert the source PNG image to JPEG':
    ERROR_CODES.FILE_CONVERSION_FAILED,
  'Instagram image publish could not load the source image binary':
    ERROR_CODES.ATTACHMENT_BINARY_MISSING,
  'Instagram media container creation did not return an id':
    ERROR_CODES.PROVIDER_REQUEST_FAILED,
  'Instagram media container id is required': ERROR_CODES.INVALID_REQUEST,
  'Instagram post URL was not found in recent media': ERROR_CODES.PROVIDER_REQUEST_FAILED,
  'Instagram post permalink is not available yet': ERROR_CODES.PROVIDER_REQUEST_FAILED,
  'Instagram post-auth return URL is invalid for this client': ERROR_CODES.INVALID_URL,
  'Instagram publish requires imageUrl or videoUrl': ERROR_CODES.MEDIA_INPUT_INVALID,
  'Instagram publish requires a media URL': ERROR_CODES.MEDIA_INPUT_INVALID,
  'Instagram reply requires a message body': ERROR_CODES.SEND_BODY_MISSING,
  'Instagram reply requires commentId or parentCommentId': ERROR_CODES.INVALID_REQUEST,
  'Instagram send does not support workbook attachments yet':
    ERROR_CODES.CHANNEL_ATTACHMENTS_UNSUPPORTED,
  'Instagram user ID is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Invalid token format': ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED,
  'Invalid token issuer': ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED,
  'Invalid token signature': ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED,
  'Invalid token type': ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED,
  'LinkedIn API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'LinkedIn OAuth scopes are required': ERROR_CODES.PROVIDER_SCOPE_MISSING,
  'LinkedIn OAuth token exchange did not return an access token':
    ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED,
  'LinkedIn access token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'LinkedIn send does not support attachments yet': ERROR_CODES.CHANNEL_ATTACHMENTS_UNSUPPORTED,
  'LinkedIn send requires a message body': ERROR_CODES.SEND_BODY_MISSING,
  'METACELLS_AUTH_SECRET is required': ERROR_CODES.AUTH_SECRET_MISSING,
  'Mobile automation payload is missing automation.id': ERROR_CODES.INVALID_REQUEST,
  'Mobile automation run was not found': ERROR_CODES.RESOURCE_NOT_FOUND,
  'No configured Instagram channel matched the webhook payload or signature':
    ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'No enabled CARDS channel is configured': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'No enabled REVOLUT_CARDS channel is configured': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'No enabled WISE_CARDS channel is configured': ERROR_CODES.CHANNEL_NOT_CONFIGURED,
  'No Facebook Pages were returned for the connected account': ERROR_CODES.PERMISSION_DENIED,
  'OAuth bearer-store provider is required': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'OAuth bearer-store resourceId is required': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'OAuth client ID is required': ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'OAuth client ID is required for Google Drive connect': ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'OAuth client secret is required': ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'OAuth client secret is required for Google Drive connect':
    ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'OAuth grant accountId is required': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'OAuth grant id is required': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'OAuth grant provider is required': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'OAuth refresh token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'OAuth token response did not include access_token': ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED,
  'Only photo or video can be accepted as media type.': ERROR_CODES.MEDIA_INPUT_INVALID,
  'PAN reveal URL not available': ERROR_CODES.PROVIDER_REQUEST_FAILED,
  'Platform must be android or ios': ERROR_CODES.PUSH_INPUT_INVALID,
  'Public app base URL is required for Google Drive OAuth': ERROR_CODES.PUBLIC_BASE_URL_MISSING,
  'Public app base URL is required for Google sign-in': ERROR_CODES.PUBLIC_BASE_URL_MISSING,
  'Public app base URL is required for OAuth connect': ERROR_CODES.PUBLIC_BASE_URL_MISSING,
  'Public backend base URL is required for Instagram OAuth': ERROR_CODES.PUBLIC_BASE_URL_MISSING,
  'Push provider is required': ERROR_CODES.PUSH_INPUT_INVALID,
  'REVOLUT_CARDS API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'REVOLUT_CARDS API token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'RUN_AT requires a date/time value': ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'RUN_AT target is required': ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'RUN_AT target must be an @cell reference or a formula call':
    ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'RUN_ON requires a schedule description': ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'RUN_ON target is required': ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'RUN_ON target must be an @cell reference or a formula call':
    ERROR_CODES.FORMULA_ARGUMENT_INVALID,
  'Reddit API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Reddit OAuth credentials are not configured in the main app environment':
    ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'Reddit OAuth scopes are required': ERROR_CODES.PROVIDER_SCOPE_MISSING,
  'Reddit OAuth token exchange did not return an access token':
    ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED,
  'Reddit access token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'Reddit refresh token exchange did not return an access token':
    ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED,
  'Reddit send does not support attachments yet': ERROR_CODES.CHANNEL_ATTACHMENTS_UNSUPPORTED,
  'Reddit send requires a message body': ERROR_CODES.SEND_BODY_MISSING,
  'Reddit send requires a subreddit or a default subreddit': ERROR_CODES.SEND_RECIPIENT_MISSING,
  'Reddit send requires a title': ERROR_CODES.SEND_BODY_MISSING,
  'Refresh token is missing': ERROR_CODES.SIGN_IN_REQUIRED,
  'SMTP from address is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'SMTP host is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'SMTP password is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'SMTP username is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Schedule must be active before running now': ERROR_CODES.INVALID_REQUEST,
  'Scheduled invocation not found': ERROR_CODES.SCHEDULE_NOT_FOUND,
  'Scheduled invocation target is missing': ERROR_CODES.SCHEDULE_TARGET_INVALID,
  'Scheduled invocation target kind is not supported': ERROR_CODES.SCHEDULE_TARGET_INVALID,
  'Secure random generator unavailable': ERROR_CODES.SECURE_RANDOM_UNAVAILABLE,
  'Selected files are too large. Keep total upload size under 16 MB.':
    ERROR_CODES.FILE_TOO_LARGE,
  'Shell command is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Sheet document id is required': ERROR_CODES.INVALID_REQUEST,
  'Telegram attachment binary could not be loaded': ERROR_CODES.ATTACHMENT_BINARY_MISSING,
  'Telegram attachment is missing binary artifact data': ERROR_CODES.ATTACHMENT_BINARY_MISSING,
  'Telegram bot token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'Telegram chat id is required': ERROR_CODES.SEND_RECIPIENT_MISSING,
  'Telegram file path is missing': ERROR_CODES.FILE_MISSING,
  'Telegram send requires a message body': ERROR_CODES.SEND_BODY_MISSING,
  'Telegraf export is missing': ERROR_CODES.CHANNEL_PACKAGE_UNAVAILABLE,
  'Token expired': ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED,
  'Token is not active yet': ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED,
  'Twitter/X API base URL is required': ERROR_CODES.REQUIRED_SETTING_MISSING,
  'Twitter/X OAuth token exchange did not return an access token':
    ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED,
  'Twitter/X access token is required': ERROR_CODES.OAUTH_TOKEN_MISSING,
  'Twitter/X refresh token exchange did not return an access token':
    ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED,
  'Twitter/X send does not support attachments yet': ERROR_CODES.CHANNEL_ATTACHMENTS_UNSUPPORTED,
  'Twitter/X send requires a message body': ERROR_CODES.SEND_BODY_MISSING,
  'Unsupported token algorithm': ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED,
  'Virtual formula definition was not installed': ERROR_CODES.VIRTUAL_FORMULA_NOT_FOUND,
  'Virtual formula run completed without a materialized user result':
    ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'Virtual formula run did not start correctly': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
  'Workbook not found': ERROR_CODES.WORKBOOK_NOT_FOUND,
  'Workbook not found for Instagram formula': ERROR_CODES.WORKBOOK_NOT_FOUND,
  'Workbook not found for deferred action': ERROR_CODES.WORKBOOK_NOT_FOUND,
  'Workbook not found for scheduled invocation': ERROR_CODES.WORKBOOK_NOT_FOUND,
  'Workbook persistence methods are unavailable': ERROR_CODES.METHOD_UNAVAILABLE,
  'X OAuth credentials are not configured in the main app environment':
    ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED,
  'X OAuth scopes are required': ERROR_CODES.PROVIDER_SCOPE_MISSING,
  'createGenericCardProviderFormulaDefinitions requires connectorId':
    ERROR_CODES.DEFINITION_INVALID,
  'nodemailer createTransport export is missing': ERROR_CODES.CHANNEL_PACKAGE_UNAVAILABLE,
  'useAuth requires AuthProvider': ERROR_CODES.INTERNAL_INVARIANT_FAILED,
});

export const RAW_ERROR_PATTERNS = Object.freeze([
  [/access token (is required|was not returned|did not return)/i, ERROR_CODES.OAUTH_TOKEN_MISSING],
  [/api base url is required/i, ERROR_CODES.REQUIRED_SETTING_MISSING],
  [/attachment.*(binary|artifact).*missing/i, ERROR_CODES.ATTACHMENT_BINARY_MISSING],
  [/attachment exceeds \d+ bytes/i, ERROR_CODES.FILE_TOO_LARGE],
  [/auth.*not configured/i, ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED],
  [/authorization (session|code).*missing/i, ERROR_CODES.OAUTH_SESSION_EXPIRED],
  [/authorization session.*expired/i, ERROR_CODES.OAUTH_SESSION_EXPIRED],
  [/channel .*does not support formula invocations/i, ERROR_CODES.CHANNEL_FORMULA_UNSUPPORTED],
  [/channel .*does not support send actions/i, ERROR_CODES.CHANNEL_FORMULA_UNSUPPORTED],
  [/database store .*not connected/i, ERROR_CODES.DATABASE_UNAVAILABLE],
  [/does not support attachments/i, ERROR_CODES.CHANNEL_ATTACHMENTS_UNSUPPORTED],
  [/file .* is too large/i, ERROR_CODES.FILE_TOO_LARGE],
  [/formula syntax error/i, ERROR_CODES.FORMULA_ARGUMENT_INVALID],
  [/oauth .*credentials.*not configured/i, ERROR_CODES.OAUTH_CLIENT_NOT_CONFIGURED],
  [/oauth .*scopes? (are|is) required/i, ERROR_CODES.PROVIDER_SCOPE_MISSING],
  [/oauth .*token.*did not include/i, ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED],
  [/oauth token exchange did not return/i, ERROR_CODES.PROVIDER_TOKEN_EXCHANGE_FAILED],
  [/provider .*not found/i, ERROR_CODES.PROVIDER_NOT_FOUND],
  [/rate.?limit|too many requests|http 429/i, ERROR_CODES.PROVIDER_RATE_LIMITED],
  [/requires a message body/i, ERROR_CODES.SEND_BODY_MISSING],
  [/requires (imageurl|videourl|a media url)/i, ERROR_CODES.MEDIA_INPUT_INVALID],
  [/requires .*recipient|requires .*chat id|requires .*subreddit/i, ERROR_CODES.SEND_RECIPIENT_MISSING],
  [/selected files are too large/i, ERROR_CODES.FILE_TOO_LARGE],
  [/timed out|timeout/i, ERROR_CODES.PROVIDER_REQUEST_FAILED],
  [/token (expired|signature|format|issuer|type|algorithm)/i, ERROR_CODES.AUTH_TOKEN_INVALID_OR_EXPIRED],
  [/unknown assistant tool/i, ERROR_CODES.METHOD_UNAVAILABLE],
  [/unknown method/i, ERROR_CODES.METHOD_UNAVAILABLE],
  [/unknown sheet/i, ERROR_CODES.INVALID_CELL],
  [/unsupported .*formula/i, ERROR_CODES.CHANNEL_FORMULA_UNSUPPORTED],
  [/unsupported .*operator/i, ERROR_CODES.INTERNAL_INVARIANT_FAILED],
  [/workbook .*not found/i, ERROR_CODES.WORKBOOK_NOT_FOUND],
]);

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function isPublicCode(value) {
  return /^E\d{3}$/.test(normalizeText(value));
}

export function normalizeCatalogCode(value) {
  const text = normalizeText(value);
  if (!text) return ERROR_CODES.UNKNOWN;
  if (ERROR_DEFINITIONS[text]) return text;
  if (LEGACY_ERROR_CODE_ALIASES[text]) return LEGACY_ERROR_CODE_ALIASES[text];
  if (RAW_ERROR_MESSAGE_ALIASES[text]) return RAW_ERROR_MESSAGE_ALIASES[text];
  return isPublicCode(text) ? text : ERROR_CODES.UNKNOWN;
}

export function getErrorDefinition(codeOrAlias) {
  const code = normalizeCatalogCode(codeOrAlias);
  return ERROR_DEFINITIONS[code] || ERROR_DEFINITIONS[ERROR_CODES.UNKNOWN];
}

export function matchErrorMessage(message) {
  const text = normalizeText(message);
  if (!text) return ERROR_CODES.UNKNOWN;
  if (RAW_ERROR_MESSAGE_ALIASES[text]) return RAW_ERROR_MESSAGE_ALIASES[text];
  for (let index = 0; index < RAW_ERROR_PATTERNS.length; index += 1) {
    const [pattern, code] = RAW_ERROR_PATTERNS[index];
    if (pattern.test(text)) return code;
  }
  return ERROR_CODES.UNKNOWN;
}

export function resolveErrorCode(errorOrCode) {
  if (typeof errorOrCode === 'string') {
    const normalized = normalizeCatalogCode(errorOrCode);
    return normalized === ERROR_CODES.UNKNOWN ? matchErrorMessage(errorOrCode) : normalized;
  }
  const source = asPlainObject(errorOrCode);
  const direct = normalizeCatalogCode(source.error || source.code || source.type);
  if (direct !== ERROR_CODES.UNKNOWN) return direct;
  const reasonCode = matchErrorMessage(source.reason);
  if (reasonCode !== ERROR_CODES.UNKNOWN) return reasonCode;
  return matchErrorMessage(source.message);
}

export function buildErrorDetails(codeOrAlias, options = {}) {
  const source = asPlainObject(options);
  const details = asPlainObject(source.details);
  const code = normalizeCatalogCode(codeOrAlias);
  const definition = getErrorDefinition(code);
  const developerMessage = normalizeText(
    source.developerMessage || details.developerMessage || source.reason || source.message,
  );
  const causeMessage = normalizeText(
    source.causeMessage || details.causeMessage || source.cause?.message,
  );
  return {
    code,
    group: definition.group,
    owner: definition.owner,
    userTitle: definition.userTitle,
    userMessage: definition.userMessage,
    userAction: definition.userAction,
    retryable: definition.retryable,
    technicalDescription: definition.technicalDescription,
    ...details,
    ...(developerMessage ? { developerMessage } : {}),
    ...(causeMessage ? { causeMessage } : {}),
  };
}

export function getUserErrorMessage(codeOrAlias, options = {}) {
  const details = buildErrorDetails(codeOrAlias, options);
  return normalizeText(options.userMessage || details.userMessage || details.userTitle);
}

export class CatalogError extends Error {
  constructor(codeOrAlias, options = {}) {
    const source = asPlainObject(options);
    const resolvedCode = normalizeCatalogCode(codeOrAlias);
    const details = buildErrorDetails(resolvedCode, source);
    const reason = normalizeText(source.userMessage || source.reason) || details.userMessage;
    super(reason || resolvedCode);
    this.name = 'CatalogError';
    this.error = resolvedCode;
    this.reason = reason;
    this.details = details;
    if (source.cause) this.cause = source.cause;
  }

  get statusCode() {
    return 400;
  }
}

export function createCatalogError(codeOrAlias, options = {}) {
  return new CatalogError(codeOrAlias, options);
}

export function describeErrorForUser(errorOrCode, options = {}) {
  const source = asPlainObject(errorOrCode);
  const code = resolveErrorCode(errorOrCode);
  const details = buildErrorDetails(code, {
    ...asPlainObject(options),
    details: {
      legacyError: normalizeText(source.error),
      legacyReason: normalizeText(source.reason || source.message),
      ...asPlainObject(options.details),
    },
  });
  return {
    code,
    title: details.userTitle,
    message: details.userMessage,
    action: details.userAction,
    retryable: details.retryable,
    details,
  };
}

export function isKnownCatalogCode(value) {
  return !!ERROR_DEFINITIONS[normalizeCatalogCode(value)];
}
