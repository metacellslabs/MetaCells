# Last Two Caller Logs - Gantt View
Generated from cleaned diagnostic txt files.

## latest - 01-latest-03246CC57D1DAE0C877AE332.txt

Window: 16:30:39.704 - 16:31:13.436 (33.732s)
Task: Ура! Позвони Денису и скажи, что Шад ждет его в концертном зале в восемь вечера. Срочно!

```mermaid
gantt
    title latest caller timeline
    dateFormat  YYYY-MM-DDTHH:mm:ss.SSSZ
    axisFormat %H:%M:%S
    section Agent audio
    Agent - Денис Шад ждет тебя в концертном зале в восемь вечера. Срочно! : 2026-06-22T16:30:49.850Z, 1s
    Agent - Денис тебя ждет Шад в концертном зале в восемь вечера. Это срочно. : 2026-06-22T16:30:54.005Z, 2s
    Agent - resp_DtbqAr3xIWxtFHaYPMvxP : 2026-06-22T16:31:11.007Z, 1s
    section Callee speech
    Callee - Да конечно. [substantive] : 2026-06-22T16:30:51.663Z, 2s
    Callee - Լուչա [filler] : 2026-06-22T16:30:56.122Z, 1s
    Callee - 라자 [filler] : 2026-06-22T16:30:59.821Z, 1s
    Callee - او [filler] : 2026-06-22T16:31:05.261Z, 1s
    Callee - Приезжаешь блин. [substantive] : 2026-06-22T16:31:08.422Z, 2s
    section Backend decisions
    Transcribed - Да конечно. -> substantive : 2026-06-22T16:30:53.815Z, 1s
    Transcribed - Լուչա -> filler : 2026-06-22T16:30:57.768Z, 1s
    Transcribed - 라자 -> filler : 2026-06-22T16:31:01.490Z, 1s
    Transcribed - او -> filler : 2026-06-22T16:31:06.778Z, 1s
    Transcribed - Приезжаешь блин. -> substantive : 2026-06-22T16:31:10.815Z, 1s
    section Call events
    voice.call.openai_accepted : 2026-06-22T16:30:49.031Z, 1s
    voice.call.telnyx.bridged : 2026-06-22T16:30:50.119Z, 1s
    voice.call.telnyx.bridged : 2026-06-22T16:30:50.148Z, 1s
    error (received) : 2026-06-22T16:30:53.988Z, 1s
    error (received) : 2026-06-22T16:31:10.091Z, 1s
    voice.call.telnyx.hangup : 2026-06-22T16:31:10.968Z, 1s
    voice.call.telnyx.hangup : 2026-06-22T16:31:10.981Z, 1s
    error (received) : 2026-06-22T16:31:10.988Z, 1s
    voice.call.report : 2026-06-22T16:31:13.436Z, 1s
```

## previous - 02-previous-F4D0346F675E6C993ABAE8F6.txt

Window: 16:02:31.381 - 16:02:50.437 (19.056s)
Task: Ты ассистент Юры Зубра. Позвони Денису и выясни у него, насколько он знает курс физики за 9 класс. Задавай ему разные вопросы по законам и так далее.

```mermaid
gantt
    title previous caller timeline
    dateFormat  YYYY-MM-DDTHH:mm:ss.SSSZ
    axisFormat %H:%M:%S
    section Agent audio
    Agent - Привет Денис! Это ассистент Юры Зубра. Давай проверим как ты знаешь курс физики за : 2026-06-22T16:02:37.421Z, 3s
    Agent - Денис давай сразу к делу. Первый вопрос - сформулируй закон сохранения энергии и п : 2026-06-22T16:02:40.438Z, 2s
    section Callee speech
    Callee - Ēvočiča. [substantive] : 2026-06-22T16:02:37.833Z, 1s
    Callee - Ehh [filler] : 2026-06-22T16:02:39.855Z, 1s
    Callee - item_DtbOhAmGiKHMXpXB5HF9k : 2026-06-22T16:02:47.417Z, 3s
    section Backend decisions
    Transcribed - Ēvočiča. -> substantive : 2026-06-22T16:02:39.749Z, 1s
    Transcribed - Ehh -> filler : 2026-06-22T16:02:41.388Z, 1s
    section Call events
    voice.call.openai_accepted : 2026-06-22T16:02:36.633Z, 1s
    voice.call.telnyx.bridged : 2026-06-22T16:02:37.253Z, 1s
    voice.call.telnyx.bridged : 2026-06-22T16:02:37.312Z, 1s
    voice.call.telnyx.hangup : 2026-06-22T16:02:48.084Z, 1s
    voice.call.telnyx.hangup : 2026-06-22T16:02:48.104Z, 1s
    backend.response_cancel (speech_interrupt_timer) : 2026-06-22T16:02:49.422Z, 1s
    voice.call.report : 2026-06-22T16:02:50.437Z, 1s
```
