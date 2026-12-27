"""flowcheck — browser flow checks with state verification after each step.

Runs against local fixture pages only. The point is the pattern that
survives real stores: dismiss the popup, verify session state, check
the cart actually changed, and stop before payment for a human.
"""
from pathlib import Path

from playwright.sync_api import Page, expect

FIXTURE = Path(__file__).parent / "fixtures" / "shop.html"


def dismiss_popup(page: Page) -> bool:
    """Close a blocking dialog if present. Returns True if one was closed."""
    close = page.get_by_role("button", name="No thanks")
    if close.is_visible():
        close.click()
        expect(page.get_by_role("dialog")).to_have_count(0)
        return True
    return False


def ensure_signed_in(page: Page) -> None:
    """Sign in if needed, then verify state — never assume the click worked."""
    if "signed out" in page.locator("#session").inner_text():
        page.get_by_role("button", name="Sign in").click()
    expect(page.locator("#session")).to_contain_text("signed in")


def add_first_item(page: Page) -> int:
    """Add the first product and verify the cart count changed."""
    before = int(page.locator("#cart-count").inner_text())
    page.get_by_role("button", name="Add to cart").first.click()
    expect(page.locator("#cart-count")).to_have_text(str(before + 1))
    return before + 1


def run_checkout_flow(page: Page) -> str:
    """Full flow. Stops at payment: a human approves money movement."""
    page.goto(FIXTURE.as_uri())
    dismiss_popup(page)
    ensure_signed_in(page)
    count = add_first_item(page)
    checkout = page.get_by_role("button", name="Checkout")
    expect(checkout).to_be_enabled()
    checkout.click()
    expect(page.locator("#status")).to_contain_text("payment stops here")
    return f"checkout reached with {count} item(s), stopped before payment"
