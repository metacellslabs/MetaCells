# VECLOOKUPS end-to-end on a fresh workbook + fresh test sheet.

set A1 "basic"
set B1 "Starter plan"
set A2 "pro"
set B2 "Professional plan"
set A3 "enterprise"
set B3 "Enterprise rollout"

seed_embedding "professional" query [1,0]
seed_embedding "basic" passage [0.1,0.9]
seed_embedding "Starter plan" passage [0.2,0.8]
seed_embedding "pro" passage [0.95,0.05]
seed_embedding "Professional plan" passage [1,0]
seed_embedding "enterprise" passage [0.5,0.5]
seed_embedding "Enterprise rollout" passage [0.4,0.6]

set D1 "=VECLOOKUPS(A1:B3, \"professional\", 2, 2)"
expect_eventually D1 cellState equals "resolved" within 10000
expect_eventually D2 cellState equals "resolved" within 10000
expect D1 outputText equals "Professional plan"
expect D2 outputText equals "Enterprise rollout"
