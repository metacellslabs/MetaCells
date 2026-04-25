# Website media: region-only recording and GIF export.
# Records only the workbook table viewport instead of the full browser frame.

set A1 "Region capture"
set A2 "Only the grid area should be visible in this GIF."
wait 400

media_start ../website/generated-media/region-grid.gif selector .table-wrap
activate B2
type_cell B2 "=FILE(\"region-notes.txt\", A2)" delay 30
expect_eventually B2 outputText contains "region-notes.txt" within 15000
media_stop

media_screenshot ../website/generated-media/region-grid.png selector .table-wrap
