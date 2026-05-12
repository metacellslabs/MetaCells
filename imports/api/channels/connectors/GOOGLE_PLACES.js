import { defineChannelConnector } from './definition.js';

export default defineChannelConnector({
  id: 'google-places',
  type: 'google-places',
  name: 'Google Places',
  description:
    'Find nearby organizations with Google Maps Platform Places data and spill contact rows into workbooks.',
  packageName: 'Google Maps Platform Places API',
  supportsReceive: false,
  supportsSend: false,
  supportsSearch: true,
  capabilities: {
    test: true,
    send: false,
    receive: false,
    search: true,
    actions: ['search'],
    entities: ['place', 'business', 'organization'],
  },
  settingsFields: [
    {
      key: 'label',
      label: 'Channel label',
      type: 'text',
      placeholder: 'places',
      defaultValue: 'places',
    },
    { key: 'enabled', label: 'Enabled', type: 'checkbox', defaultValue: true },
    {
      key: 'apiKey',
      label: 'Google Maps API key',
      type: 'password',
      placeholder: 'AIza...',
      defaultValue: '',
      helpText:
        'Server-side Google Maps Platform key with Places API (New) and Geocoding API enabled.',
    },
    {
      key: 'apiKeyEnv',
      label: 'API key env variable',
      type: 'text',
      placeholder: 'METACELLS_GOOGLE_PLACES_API_KEY',
      defaultValue: 'METACELLS_GOOGLE_PLACES_API_KEY',
      helpText:
        'Optional operator-managed fallback. The key value is read only on the server.',
    },
    {
      key: 'placesApiBaseUrl',
      label: 'Places API base URL',
      type: 'text',
      placeholder: 'https://places.googleapis.com/v1',
      defaultValue: 'https://places.googleapis.com/v1',
    },
    {
      key: 'geocodingApiBaseUrl',
      label: 'Geocoding API URL',
      type: 'text',
      placeholder: 'https://maps.googleapis.com/maps/api/geocode/json',
      defaultValue: 'https://maps.googleapis.com/maps/api/geocode/json',
    },
    {
      key: 'defaultRadiusMeters',
      label: 'Default radius meters',
      type: 'number',
      placeholder: '5000',
      defaultValue: 5000,
    },
    {
      key: 'defaultLimit',
      label: 'Default result count',
      type: 'number',
      placeholder: '10',
      defaultValue: 10,
    },
    {
      key: 'maxLimit',
      label: 'Maximum result count',
      type: 'number',
      placeholder: '20',
      defaultValue: 20,
    },
  ],
  searchParams: ['request', 'query', 'location', 'limit', 'radiusMeters'],
  mentioningFormulas: [
    '=PLACES("10 dentists within 5 km of Kamppi Helsinki")',
    '=PLACES("coffee shops near 1600 Amphitheatre Parkway")',
    '=PLACES("аптеки рядом с метро Арбатская")',
  ],
  help: [
    'Use `PLACES(request)` to find nearby organizations from a plain-text request.',
    'The result spills `phone`, `address`, `name`, `website`, and `rating` columns.',
    'API keys stay server-side and are resolved from the channel settings or the configured env variable.',
  ],
});
