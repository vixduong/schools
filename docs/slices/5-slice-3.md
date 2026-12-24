# Phase 5, slice 3: Paid channels

Slice 3 of `docs/phase-5.md` (decisions A5, A6). Standing rules as slice 1. Builds on notices (1a slice 7) and on the shape of the signing provider (1b slice 6).

Two parts, each committed on its own: **Part A, backend**, then **Part B, frontend**. Money and phone numbers: Part A gets the review's security focus.

Done when a notice that would pass the School's limit is not sent on the paid channel, every message has a row with its cost and result, and without a provider nothing is sent.

## Terms (`GLOSSARY.md`)

- **Paid channel**: Zalo or SMS, sent through a provider the School has registered with. **Message**: one notice to one Guardian on one paid channel.

## Model (new app `channels`)

- **`ChannelSetting`** (tenant): `channel` (`zalo`, `sms`), `enabled`, `price` (đồng per message or, for SMS, per part; whole), `monthly_limit` (đồng), `template_id`, `sender_name`. `price`, `template_id` and `sender_name` by the platform operator's command; `enabled` and `monthly_limit` by the principal board. Provider secrets are in the environment, never in the database or the API.
- **`ChannelSend`** (tenant): `notice`, `channel`, `asked_by`, `recipients`, `estimated_cost`, `status` (`queued`, `sending`, `done`, `refused_limit`), `created_at`. One per notice x channel.
- **`Message`** (tenant): `send`, `membership`, `status` (`queued` → `sent` → `delivered` or `failed`; `queued` → `skipped` with the reason: no number, no longer linked), `parts`, `cost`, `provider`, `provider_ref`, `error_code`, times. Unique per send x membership. The number itself is not stored on it.
- **The limit is held in the database**: function `channel_reserve(school, channel, amount)` locks the setting, adds up this month's messages (queued and sent at their cost, the School's month) and refuses past the limit. The whole send is reserved at once, or nothing is.
- A price changed later does not change a cost already written.
- Audited; the log says how many and what they cost, never to whom.

## Sending

- `channels/providers.py`: `send(to, template_id, params, reference) -> Sent(ref) | Refused(code)`, `status(ref)`. `CHANNEL_PROVIDERS` names a class per channel; unset: 409 `no_provider`. The fake lives in the tests and cannot be loaded elsewhere, as `FakeProvider` of signing.
- A task sends message by message: the row is `sending` and committed before the call, with our own reference as the provider's idempotency key; an answer that never came is **not** sent again by itself: it is `failed`, `unknown`, and counted as paid until the provider says otherwise.
- 7:00 to 21:00 in the School's time: a send outside it waits for the morning (A5).
- The text is the template's: School's name, the student's given name, "có thông báo mới từ nhà trường", the School's address. **Never the notice's title or body.**
- Only Guardians linked now, with a number, who have not turned the channel off (`ChannelOptOut`, set by the Guardian on their page).

## Permissions and API

- `channel.configure`: ✔ principal board; 👁 School admin. `channel.send`: ✔ principal board (whole-School notices), ✔ homeroom teacher (own class's notices), after the notice is sent in the app.
- `GET channels/` (settings, used this month), `PATCH channels/<channel>/` {enabled, monthly_limit, shown_limit}; `GET notices/<id>/channels/` (price now, recipients with a number, estimate, what remains), `POST notices/<id>/channels/<channel>/` {estimated_cost, recipients}: refused as `changed` when either differs; `GET channels/usage/?month=`: per send.

## Screen (Part B)

- Sent notice: **Gửi thêm qua Zalo / SMS**: "142 phụ huynh có số điện thoại, 9 không có. Ước tính 42.600 đ. Tháng này còn 157.400 đ." and a confirmation.
- `/setup/channels`: on or off, the monthly limit, usage by month.
- Without a provider: "Trường chưa kết nối dịch vụ gửi tin." Nothing else changes.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: two sends at once at the limit; the month's edge; a price change; no provider; an exception, a timeout and an unknown answer from the provider: never twice; night; opt-out; an ended link; roles; School B; logs and audit without numbers or names; the fake not loadable; RLS; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Deviations (Part A)

- **A Guardian agrees first.** `ChannelConsent` (append-only, the latest row counts) in place of `ChannelOptOut`: one who never agreed gets nothing, as one who took it back. So a new School's channels reach nobody until Guardians agree on their page, and the estimate has three numbers: `recipients`, `without_number`, `not_agreed`. Endpoints: `GET portal/channels/`, `PUT portal/channels/<channel>/` {given}; matrix row "Agree to messages on a paid channel" (`channel.consent`).
- **No callback from outside.** Reports by webhook are not in this slice, so there is no such URL. The provider is asked (`check_messages`: 10 minutes, 1 hour, 6 hours, 1 day and 3 days after one another) for each message that is `sent` or without an answer. Whoever adds a webhook has to verify it, refuse a replay and find the School by the message, not by the request.
- **`status(reference, ref)`** takes our own reference too: after a lost answer there is no other. It is a UUID on the message (`reference`), since an id comes back after a restore. `send` takes the sender's name.
- **`Message.status` has `sending`** and there is no `reason`: `error_code` says why a message was skipped (`channel_off`, `not_linked`, `no_number`, `not_agreed`, `text_changed`). A provider's code that is no short code, or has seven digits, is `other`.
- **What counts as used this month**: what was handed over in it, and everything still queued, whenever it was asked for. So a send asked for on the last night holds the old month's limit and is paid for in the new one's. `channel_reserve` is asked by the send and again by a trigger on the messages (`message_within_limit`). A limit lowered later does not call back messages already queued; turning the channel off does, at once: the `PATCH` skips them (`channel_off`, cost 0), so none goes out when the channel is on again. One a worker has handed over by then goes out; if the provider does not take it (`NotNow`), it is skipped too. The send itself stays `queued` until its next turn, and the screen says it is over. The ledger goes by the day a send was asked for.
- **A refused send may be asked again**: one per notice and channel, but for `refused_limit` (201 with that status, so that the row stays).
- **A worker that died**: a turn queues the next one (15 minutes on) before it calls the provider. A message handed over more than 10 minutes ago without an answer is `unknown`. One that dies before that, in the first transaction, leaves a send with no turn that holds its share of the limit: `manage.py resume_sends` queues one for every send that is not done and has none. It belongs in the deployment's scheduler beside `end_attempts`, every five minutes.
- **A worker without a provider**, or with one that cannot be built, skips nothing: the messages stay `queued`, hold the limit and wait for the next turn, until the worker's configuration is right or the board turns the channel off (`channel_off`, which is asked first).
- **Not accepted, try later** is a third answer of `send`, `NotNow`: the turn ends and the message is `queued` again (`error_code` `try_later`, no `claimed_at`, not counted as paid, still held against the limit). It is the only way back from `sending`. An adapter may give it only when it knows that nothing was accepted.
- **Before a first real adapter**: a Guardian's phone number must be verified (nothing checks today that the number on the Account is theirs), and consent asked again when the number changes (today a yes given for the old number holds for the new one). Neither is built.
- **SMS parts** are counted from our own text (`TEXT` in `channels/sending.py`) as UCS-2: 70 letters, then 67 a part. The template registered with the provider must say the same. **Not verified** against a provider. A message whose text has grown since past the parts paid for is skipped.
- **A Guardian of several students** gets one message, with the name of the one added first.
- **Connected** is a provider named in the configuration (it is not built to say so, so a broken one never keeps a Guardian from taking a consent back) and a price entered (`manage.py set_channel`, as the owner role). Reads answer without them, with `connected: false`; a send answers 409, and so does a `PATCH` before the price is there. The price is 1 to 10,000 đồng: one of 0 would pass any limit.
- **Who sends**: the board any whole-School notice, also the School admin's; the homeroom teacher any notice to the own class's Guardians. That is the view's rule; that no other notice goes out is the database's too (`channelsend_audience`).
- **Refusals**: 400 `{status: ["off" | "already_sent"]}`, `{estimated_cost: ["changed"]}`, `{recipients: ["none" | "changed"]}`, and of a setting `{monthly_limit: ["changed"]}`.

## Deviations (Part B)

- **The sentence before sending** has the third number and says "at most": "142 phụ huynh sẽ nhận, 9 không có số điện thoại, 12 chưa đồng ý nhận. Ước tính tối đa 42.600 đ. Tháng này còn 157.400 đ." It is said again in the confirmation, which is of those very figures: when they are read again and differ, nothing can be sent before the new ones are confirmed. While they are read again, or could not be, nothing can be sent either.
- **The server compares what was shown**: `POST` takes the cost and the number of recipients, `PATCH` the monthly limit (`shown_limit`: required with a new limit, sent also when a channel is turned on, not when it is turned off).
- **The board finds only its own notices.** It may send the School admin's whole-School notices on a paid channel, but no list shows them to it (Đã gửi is the sender's), so there is no button for them.
- **`failed` counts the unknown answers too**, so the screens say "không gửi được hoặc chưa rõ kết quả"; the API does not part them.
- **The Guardian's page names the number as the account's**, not by its digits: no answer of the API holds the member's own number. It is asked for by person, not by child, and stays for whoever has a consent to take back. Agreeing needs a connected channel, taking back does not. Without a linked student the header has no link to the page, so such a member finds it by its address alone; nothing is sent to them meanwhile (`not_linked`).
- **A channel that lost its provider can still be turned off** in `/setup/channels` (its waiting messages hold the limit until then); nothing else can be changed there.
- **A new limit** is typed as digits or with points every three ("2.00" is refused), and confirmed with the old and the new amount; one request changes one field. The price has no control.

## Not in this slice

A real adapter (the School names its provider; Zalo's and the SMS partner's terms and current API are read then); buying credit; delivery reports by webhook; replies; codes for sign-in by SMS.
