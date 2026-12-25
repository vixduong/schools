# Signing, Zalo and SMS, Pandoc, December 2026

Web research of 2026-12-25 for the lines of `docs/open-decisions.md` that wait for a provider or for counsel. Pages were read through a fetch tool that summarises; several official sites refused it. **Not opened** marks what must be read before it is relied on.

## Digital signing

**Recommendation: ask VNPT SmartCA first, Viettel MySign second.** VNPT is the only one whose API specification could be opened (v2.0, 2022-11-11: certificates, sign a hash, state of a transaction, webhook), which fits `docs/slices/1b-slice-8.md`'s adapter.

- Decree 23/2025/NĐ-CP, in force from 2025-04-10, knows remote signing (Art. 26) and lets a provider keep the key (Art. 37); its Art. 1 leaves out the State's own specialised signatures. Source: english.luatvietnam.vn, a translation.
- Who signs, in which order, and the providers a Ministry decision named (VNPT, BKAV, Viettel, the Government's cipher committee): `digital-report-card.md`, section 4.
- No price and no sandbox terms were found for any provider.
- **Only the owner can**: sign the contract, get test access, and ask a lawyer whether a public School signs report cards with a public certificate or one of the Government's cipher committee.

## Zalo and SMS

**Recommendation: Zalo ZNS first, SMS brandname through an aggregator for families without Zalo.** Zalo publishes 200 VND a message for most templates and 300 VND for some, before VAT (https://zalo.solutions/zns/pricing, undated). No brandname price could be read.

- Not opened: Zalo's policy on consent, and the text of Decree 91/2020. Our own rules (a Guardian agrees first, 7:00 to 21:00) are the careful reading and stay.
- Before the first adapter: verify the Guardian's number, and ask again when it changes (`docs/slices/5-slice-3.md`).
- **Only the owner can**: register the Zalo OA and the brandname, and have the templates approved.

## Pandoc

Pandoc is GPL-2.0-or-later (its `COPYRIGHT`). We run it unchanged, as a program of its own, on our server, and hand out only the document it makes. That document has the styles of Pandoc's own default `reference.docx`; whether those are covered by its licence was not settled, and a file of our own (`--reference-doc`) would end the question.

- Our reading, not a lawyer's: that is use, not distribution, so nothing of ours falls under the GPL. The GNU FAQ was not opened.
- **It changes on the day an image with Pandoc in it is given to a customer**: that is distribution, and needs the licence text and an offer of Pandoc's source. Ask counsel before then, not before.
