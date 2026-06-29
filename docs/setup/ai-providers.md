---
---

# AI Providers

AI providers power AI prompt cells, assistant workflows, operator formulas, and media generation when the selected provider supports the required capability.

## What To Configure

Open `Settings` -> `AI providers`.

For each provider:

1. Select the provider.
2. Open `Provider setup`.
3. Enter `Base URL`.
4. Enter `API Key` only when the provider requires one.
5. Enter or load the model id.
6. Use `Test`.
7. Save and activate the provider.
8. In capability defaults, pick provider/model for Text, Vision, Image, Video, Speak, or other media capabilities when those capabilities are available.

## Provider Types

- Hosted providers are useful for stronger reasoning, managed uptime, vision, media generation, and production workflows.
- Local providers are useful for desktop drafts, repeated text work, model comparison, and lower marginal cost.
- Specialized providers should be used for image, speech, video, search, or other non-text capabilities.
- MetaCells Media Server uses the local media server at `http://127.0.0.1:8421` by default and can back formulas such as `=VIDEO(...)`, `=MUSIC(...)`, `=SAY(...)`, and `=CREATE_CONTENT(...)`.
- Reference-image editing for `=IMAGE(prompt, @image)` is currently wired for OpenAI and Gemini image providers. Other image providers continue to use text-to-image unless their provider API style explicitly supports reference images.
- Gemini image generation uses the Gemini image capability defaults. Current hosted defaults are `gemini-3.1-flash-image` and `gemini-3-pro-image`; older saved `gemini-2.5-flash-image` and `gemini-3-pro-image-preview` selections are normalized at runtime to the current flash model.
- Gemini image jobs treat thumbnail generation as best-effort. If the provider returns a valid original image but the thumbnail decoder cannot read it, the workbook should still materialize the original attachment without thumbnails.
- Gemini image formulas wrap short or abstract prompts with an explicit image-generation instruction before calling Gemini, because otherwise Gemini can finish with `NO_IMAGE` for bare words, greetings, or short referenced cell values.
- Gemini video generation uses the Gemini Veo capability defaults. Current hosted defaults are `veo-3.1-fast-generate-preview` and `veo-3.1-generate-preview`; older saved `veo-3.0-fast-generate-001` selections are normalized at runtime to the current fast model.
- Gemini Veo `durationSeconds` is normalized to supported values (`4`, `6`, or `8`). Image-to-video requests include the provider-compatible person-generation parameter, and terminal no-video responses surface provider filter details when Gemini returns them.

## Safety

- Do not paste API keys into cells.
- Do not include provider secrets in documentation, screenshots, Hub packages, or example workbooks.
- Use server-managed keys or Settings where available.
- Test with fake data before using private customer context.

## Related Docs

- [Local AI Providers](../app-help-reference/local-ai-providers.md)
- [AI Workflows](../app-help-reference/ai-workflows.md)
- [AI Operators](../learn/ai-operators.md)
- [Billing](./billing.md)
