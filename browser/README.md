# flowcheck

**Browser flow checks with state verification after every step.**

Browser agents break on boring things: a popup covers the button, the
session expired, checkout is disabled until the cart changes, and the
agent clicks anyway and reports success. flowcheck is the pattern that
survives that: dismiss the popup, verify session state, check the cart
count actually changed, and stop before payment for a human.

Runs against a **local fixture page only** (`fixtures/shop.html`). No real
store, no real account, no network. The fixture simulates the three
failure shapes; the checks are the real part.

```bash
pip install -r browser/requirements.txt
playwright install chromium
python -m pytest browser/tests -q   # 5 Playwright tests, local fixture, no network
```

## What it checks

- Popup dialog is visible, dismissed, and gone — verified, not assumed.
- Session state after sign-in, and again after reload.
- Cart count increments by exactly one per add.
- Checkout stays disabled until the cart has an item.
- Full flow reaches checkout and stops before payment.

## Design decisions

- **Role-based locators** (`get_by_role`), not CSS paths. Layout changes
  break selectors; accessible names survive redesigns.
- **Verify after every step.** A click is a claim. The state check after
  it is the proof. No blind retries.
- **Payment is a human gate.** The flow stops and reports. Login,
  CAPTCHA, and payment are never automated past.

## Limits

- Local fixture, hand-written. Real stores add bot detection, A/B
  layouts, and session expiry mid-flow — not claimed here.
- One page, one flow. This is a reliability pattern demo, not a
  production browser-agent fleet.
