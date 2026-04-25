# Website media: FILE/PDF/DOCX still frame.
# Safe deterministic first-pass asset for apps/website/generated-media/.

set A1 "Launch notes\n- Audience: operators\n- Channel: Instagram\n- Status: ready for review"
set A2 "# Campaign Brief\n\n## Launch\n- Publish the operator story.\n- Keep approval before posting.\n- Attach the final brief."
set B1 "=FILE(\"launch-notes.txt\", A1)"
set B2 "=PDF(\"campaign-brief.pdf\", A2)"
set B3 "=DOCX(\"campaign-brief.docx\", A2)"
expect_eventually B1 outputText contains "launch-notes.txt" within 15000
expect_eventually B2 outputText contains "campaign-brief.pdf" within 15000
expect_eventually B3 outputText contains "campaign-brief.docx" within 15000

media_screenshot ../website/generated-media/formula-file-pdf-docx.png selector .sheet-page-shell
