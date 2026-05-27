---
sidebar_position: 29
---

# LTX Video Generation Service

LTX Video Generation Service creates video attachments from text prompts and optional reference images.

Use it when a workflow needs to:

- generate short video drafts from structured campaign inputs;
- animate an approved image attachment;
- create product reveal, social teaser, or concept clips;
- keep prompt, reference image, duration, output, and review state visible in the workbook.

Primary formula:

```text
=VIDEO(prompt, [referenceImage], [durationSeconds])
```

Examples:

```text
=VIDEO("cinematic product reveal with soft studio light", 8)
=VIDEO(@video_prompt, @approved_image, 6)
```

Typical workbook pattern:

1. Create or approve a reference image.
2. Write the motion prompt in a separate cell.
3. Choose a short duration in seconds.
4. Use `=VIDEO(@video_prompt, @approved_image, 6)`.
5. Review the generated MP4 attachment before publishing or packaging.

## Limits

- Video generation can be slower than text or image generation.
- Reference images must be stored image attachments.
- Do not place private customer data, credentials, or unreleased campaign details in shared examples.

## Related Docs

- [Artifacts And Preview](../learn/artifacts-preview.md)
- [Image Generation Service](./image-generation-service.md)
- [Media](../app-help-reference/media.md)
