# INTERACT(IMAGE(...)) iterative review flow
# Requires a live environment with image generation available.

set E8 "=INTERACT(IMAGE(\"storm over the harbor\"))"
expect_eventually E8 cellState equals "pending" within 10000
expect_request_eventually E8 kind equals "interact" within 15000
expect_request_eventually E8 payload.interaction.preview.kind equals "image" within 45000
expect_request_eventually E8 payload.interaction.slots.0.effectiveValue contains "storm over the harbor" within 15000

interact_message E8 "Prompt: cinematic storm over the harbor at dusk"
expect_request_eventually E8 payload.interaction.slots.0.effectiveValue contains "cinematic storm over the harbor at dusk" within 15000
expect_request_eventually E8 payload.interaction.chat.1.text contains "Prompt: cinematic storm over the harbor at dusk" within 15000

interact_confirm E8
expect_eventually E8 cellState equals "resolved" within 45000
expect_eventually E8 value contains "__ATTACHMENT__:" within 45000
