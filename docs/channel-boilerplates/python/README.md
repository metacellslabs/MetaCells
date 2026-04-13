# Python Channel Boilerplate

This boilerplate is for a Python sidecar or webhook bridge that a MetaCells JavaScript handler can call.

Use it when:

- the provider SDK is stronger in Python
- you already have internal Python automation around the provider
- you want to isolate provider-specific parsing or webhooks

Keep in mind:

- the in-app MetaCells channel contract still lives in JavaScript
- the JavaScript handler should call this Python service over HTTP or a queue
- OAuth session management inside MetaCells should still use the shared JS helpers

Reference docs:

- [channel-development-guide.md](../../channel-development-guide.md)
- [channel-handler-standard.md](../../channel-handler-standard.md)
- [universal-channel-architecture.md](../../universal-channel-architecture.md)
