---
sidebar_position: 28
---

# Local Speech Generation Service

Local Speech Generation Service turns workbook text into spoken output through local or client-side speech tooling.

Use it when a workflow needs to:

- preview scripts, onboarding text, voice prompts, or narration;
- create operator-friendly audio checks before publishing;
- keep draft speech generation close to the local workstation;
- use `=SPEAK(text)` as a workbook action.

Primary formula:

```text
=SPEAK(text)
```

Example:

```text
=SPEAK("Welcome to the weekly operations brief.")
```

Typical workbook pattern:

1. Draft the script in a text cell.
2. Use AI cells to shorten, localize, or adapt the script.
3. Put the final script in a reviewed cell.
4. Use `=SPEAK(@final_script)` to preview spoken output.
5. Approve or revise the script before sending it to a publishing workflow.

## Limits

- Speech output should be reviewed by a human before use in external media.
- Do not speak private user data in shared demos or public recordings.
- Local voice availability depends on the runtime and workstation setup.

## Related Docs

- [AI Workflows](../app-help-reference/ai-workflows.md)
- [Reports](../learn/reports.md)
- [Desktop App](./desktop-app.md)
