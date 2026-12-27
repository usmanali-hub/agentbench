"""Playwright tests against the local fixture shop. No network, no real store."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from playwright.sync_api import expect

from flowcheck import FIXTURE, add_first_item, dismiss_popup, ensure_signed_in, run_checkout_flow


def test_popup_blocks_then_dismisses(page):
    page.goto(FIXTURE.as_uri())
    expect(page.get_by_role("dialog")).to_be_visible()
    assert dismiss_popup(page) is True
    expect(page.get_by_role("dialog")).to_have_count(0)


def test_session_state_verified(page):
    page.goto(FIXTURE.as_uri())
    dismiss_popup(page)
    ensure_signed_in(page)
    # Reload: session must survive, and the check must see it without re-login.
    page.reload()
    dismiss_popup(page)
    ensure_signed_in(page)


def test_cart_count_actually_changes(page):
    page.goto(FIXTURE.as_uri())
    dismiss_popup(page)
    assert add_first_item(page) == 1
    assert add_first_item(page) == 2


def test_checkout_disabled_until_cart_has_item(page):
    page.goto(FIXTURE.as_uri())
    dismiss_popup(page)
    expect(page.get_by_role("button", name="Checkout")).to_be_disabled()
    add_first_item(page)
    expect(page.get_by_role("button", name="Checkout")).to_be_enabled()


def test_full_flow_stops_before_payment(page):
    result = run_checkout_flow(page)
    assert "stopped before payment" in result
