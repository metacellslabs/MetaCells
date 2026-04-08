# Attachment -> AI summary -> AI rewrite
# Assumes the workbook page is open on a writable sheet.

attach D8 "./tests/fixtures/transaction-note.txt"
expect_eventually D8 formula contains "__ATTACHMENT__:" within 10000
expect_eventually D8 cellState equals "resolved" within 20000
expect_eventually D8 outputText contains "transaction-note.txt" within 5000

set E8 "' summary @D8"
update E8
expect_eventually E8 cellState equals "resolved" within 45000
expect_eventually E8 outputText contains "428" within 45000
expect E8 outputText not_equals ""

set E11 "' in one sentence: @E8"
update E11
expect_eventually E11 cellState equals "resolved" within 45000
expect_eventually E11 outputText contains "428" within 45000
expect E11 outputText not_equals ""
