# INTERACT(VIDEO(...)) iterative review flow
# Requires a live environment with video generation available.

set E8 "=INTERACT(VIDEO(\"tracking shot through a neon city\"))"
expect_eventually E8 cellState equals "pending" within 10000
expect_request_eventually E8 kind equals "interact" within 15000
expect_request_eventually E8 payload.interaction.preview.kind equals "video" within 45000
expect_request_eventually E8 payload.interaction.slots.0.effectiveValue contains "tracking shot through a neon city" within 15000

interact_message E8 "Prompt: slow cinematic tracking shot through a neon city in rain"
expect_request_eventually E8 payload.interaction.slots.0.effectiveValue contains "slow cinematic tracking shot through a neon city in rain" within 15000
expect_request_eventually E8 payload.interaction.chat.1.text contains "Prompt: slow cinematic tracking shot through a neon city in rain" within 15000

interact_confirm E8
expect_eventually E8 cellState equals "resolved" within 45000
expect_eventually E8 value contains "__ATTACHMENT__:" within 45000
