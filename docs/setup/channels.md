---
---

# Channels

Channels connect workbook workflows to external systems.

Use channels when a workflow needs to read, send, publish, comment, upload, download, or synchronize data outside the workbook.

## Setup Pattern

1. Open `Settings`.
2. Open channel setup.
3. Choose the channel type.
4. Connect the account or enter server-managed settings.
5. Test the connection when the UI provides a test action.
6. Build the workbook with visible draft cells.
7. Add `CONFIRM` before sending or publishing.
8. Run with fake data before using real accounts.

## Good Defaults

- Keep credentials in Settings or server-side environment.
- Keep channel actions after a human review gate.
- Use named cells for recipients, captions, files, and approval messages.
- Document required channels by name only in templates and Hub packages.

## Related Docs

- [Channels](../learn/channels.md)
- [Share And Public Links](../app-help-reference/share-public-links.md)
- [Solution Best Practices](../solutions/best-practices.md)
