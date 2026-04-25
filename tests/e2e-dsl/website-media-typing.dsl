# Website media: delayed-start recording with user-like typing.
# Setup is complete before media_start; recording begins from the intentional start position.

set A1 "Internal notes"
set A2 "Customer asks for a concise launch brief and final approval."
set C1 "Output"
wait 400

media_start ../website/generated-media/typing-file-formula.webm
activate B2
type_cell B2 "=FILE(\"approval-notes.txt\", A2)" delay 35
expect_eventually B2 outputText contains "approval-notes.txt" within 15000
media_screenshot ../website/generated-media/typing-file-formula.png selector .sheet-page-shell
media_stop
