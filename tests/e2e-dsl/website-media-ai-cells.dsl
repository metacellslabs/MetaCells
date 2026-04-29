# Website media: real workbook AI cell examples.
# Captures the actual apps/app workbook UI, not a synthetic website mock.

set A1 "Product feedback"
set A2 "Trial teams finish import but ask support to configure onboarding steps."
set A3 "Admins want clearer invite status before rollout."
set B1 "AI value"
column_width A 260
column_width B 300
column_width C 140
column_width D 140
row_height 1 30
row_height 2 58
row_height 3 58
row_height 4 58
row_height 5 58
row_height 6 58
cell_wrap A1:D6 on
wait 400
media_start ../website/generated-media/formula-ai-value-real.gif selector cells A1:D6
type_cell B2 "=askAI(\"From A2:A3, choose one product-management priority. Return only a short value containing onboarding.\")" delay 25
update B2
wait 9000
activate A1
media_stop
media_screenshot ../website/generated-media/formula-ai-value-real.png selector cells A1:D6

clear A1
clear A2
clear A3
clear B1
clear B2
wait 300
set A1 "Compliance brief"
set A2 "New analytics vendor requests production event data and 24-month retention."
set A3 "Security asks for DPA, SOC2, retention, and residency checks."
set B1 "AI list"
column_width A 260
column_width B 300
column_width C 140
column_width D 140
row_height 1 30
row_height 2 58
row_height 3 58
row_height 4 58
row_height 5 58
row_height 6 58
cell_wrap A1:D6 on
wait 400
media_start ../website/generated-media/formula-ai-list-real.gif selector cells A1:D6
type_cell B2 "=listAI(\"Output exactly four unique short labels, no numbering, no duplicates: DPA review; SOC2 evidence; Residency check; Retention limit.\", 4)" delay 25
update B2
wait 12000
activate A1
media_stop
media_screenshot ../website/generated-media/formula-ai-list-real.png selector cells A1:D6

clear A1
clear A2
clear A3
clear B1
clear B2
wait 300
set A1 "Ops notes"
set A2 "EU import lagging; billing export delayed; support queue rising."
set A3 "Return owner, priority, next action."
set B1 "AI table"
column_width A 260
column_width B 300
column_width C 140
column_width D 140
row_height 1 30
row_height 2 58
row_height 3 58
row_height 4 58
row_height 5 58
row_height 6 58
cell_wrap A1:D6 on
wait 400
media_start ../website/generated-media/formula-ai-table-real.gif selector cells A1:D6
type_cell B2 "=tableAI(\"Ops triage table from @A2 and @A3\", 3, 3)" delay 25
update B2
wait 30000
activate A1
media_stop
media_screenshot ../website/generated-media/formula-ai-table-real.png selector cells A1:D6
