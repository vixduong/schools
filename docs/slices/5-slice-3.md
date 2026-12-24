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
- `GET channels/` (settings, used this month), `PATCH channels/<channel>/` {enabled, monthly_limit}; `GET notices/<id>/channels/` (price now, recipients with a number, estimate, what remains), `POST notices/<id>/channels/<channel>/` {estimated_cost}: refused as `changed` when the estimate differs; `GET channels/usage/?month=`: per send.

## Screen (Part B)

- Sent notice: **Gửi thêm qua Zalo / SMS**: "142 phụ huynh có số điện thoại, 9 không có. Ước tính 42.600 đ. Tháng này còn 157.400 đ." and a confirmation.
- `/setup/channels`: on or off, the monthly limit, usage by month.
- Without a provider: "Trường chưa kết nối dịch vụ gửi tin." Nothing else changes.

## Checks

1. `make check` green; new tests seen failing first.
2. Backend: two sends at once at the limit; the month's edge; a price change; no provider; an exception, a timeout and an unknown answer from the provider: never twice; night; opt-out; an ended link; roles; School B; logs and audit without numbers or names; the fake not loadable; RLS; query counts.
3. Frontend tests per state; screenshots at 375, 768 and desktop, light and dark, viewed.

## Not in this slice

A real adapter (the School names its provider; Zalo's and the SMS partner's terms and current API are read then); buying credit; delivery reports by webhook; replies; codes for sign-in by SMS.
