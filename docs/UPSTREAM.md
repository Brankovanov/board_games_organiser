# Upstream (BoardGameGeek) facts

Status: **stub**. Filled in during Phase 0 of [PLAN.md](../PLAN.md).

Record verified answers here, with the date and source for each. Anything unverified stays
marked `VERIFY`.

## Open questions

- [ ] Dump access: requires login (user-confirmed). Terms of Service restrict robots/spiders and downloading "except with express written consent". Default is manual download and in-app import. Automated download, even with an API token, needs BGG's written permission. Do not build a web-login form (AGENTS.md rule 8).
- [ ] Terms of Service findings: no "robots" or "spiders"; no request volume beyond a human browser; no systematic collection of user data; no commercial use without written authorisation; no circumventing security features. Personal use only until BGG's position is confirmed.
- [ ] Exact CSV columns and their meaning. VERIFY
- [ ] Is a registered application token required for `/xmlapi2`, and in what header format? VERIFY
- [ ] Terms of Use: caching, display, attribution, commercial use. VERIFY

## Fixtures

- [ ] CSV sample (first 50 rows) in `test/fixtures/`
- [ ] Real `/search` XML response in `test/fixtures/`
- [ ] Real `/thing` XML response in `test/fixtures/`
