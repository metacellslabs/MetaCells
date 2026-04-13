# Node.js Channel Boilerplate

Use these files as the starting point for a native MetaCells channel implemented inside this repository.

Recommended copy targets:

- `connector.template.js` -> `app/imports/api/channels/connectors/PROVIDER.js`
- `handler.template.js` -> `app/imports/api/channels/server/handlers/provider.js`
- `formulas.template.js` -> `app/imports/api/channels/extensions/provider/formulas.js`

After copying:

1. Replace `__CHANNEL_ID__`, `__PROVIDER_SLUG__`, and labels.
2. Register the connector in `app/imports/api/channels/connectors/index.js`.
3. Register the handler in `app/imports/api/channels/server/handlers/index.js`.
4. Register formulas in `app/imports/api/channels/extensions/formulas.js` if needed.
5. Add a setup doc under `app/docs/` when OAuth or scopes are required.

Reference docs:

- [channel-development-guide.md](../../channel-development-guide.md)
- [channel-handler-standard.md](../../channel-handler-standard.md)
- [universal-channel-architecture.md](../../universal-channel-architecture.md)
- [channel-event-standard.md](../../channel-event-standard.md)
- [workbook-test-framework.md](../../workbook-test-framework.md)
