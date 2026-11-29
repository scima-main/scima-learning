"""Library PDF reader: spread layout, collapsible text panel, auto-load, link glow, and math recovery.

Everything runs against the unminified source (`site_base`). Fixtures are generated PDFs
(helpers/pdfgen.py): a 9-page linked document (reader behaviour) and a one-page maths layout
(text recovery). The reader renders 3 pages per batch, which is what the auto-load and spread
assertions lean on.
"""
import json

import pytest
from playwright.sync_api import expect

import seed as seedlib
from helpers import pages, pdfgen, storage

pytestmark = [pytest.mark.library]

SRC_ID = "src_pdf_reader"


def open_reader(page, site_base, seeded, *, settings=None, source_extra=None, data_url=None):
    src = seedlib.make_source("Paper.pdf", "Page text", source_id=SRC_ID, type="pdf")
    src["hasPdf"] = True
    src.update(source_extra or {})
    seeded(mf_state=seedlib.make_mf_state(sources=[src], settings=settings),
           extra={f"pdf_blob_{SRC_ID}": data_url or pdfgen.linked_pdf_data_url()})
    pages.goto_app(page, site_base, "/library/")
    page.locator(".source-item button", has_text="Read").first.click()
    expect(page.locator('.pdf-page-wrap[data-page="1"] canvas')).to_be_visible(timeout=15000)


def box(page, selector):
    return page.eval_on_selector(selector, "e => { const r = e.getBoundingClientRect(); return {x:r.x, y:r.y, w:r.width, h:r.height}; }")


# ── link glow ────────────────────────────────────────────────────────────────
def test_links_glow_at_rest_and_intensify_on_hover(page, site_base, seeded):
    open_reader(page, site_base, seeded)
    expect(page.locator('.pdf-page-wrap[data-page="1"] .pdf-link')).to_have_count(3, timeout=8000)
    link = page.locator('.pdf-page-wrap[data-page="1"] .pdf-link').first
    rest = link.evaluate("e => getComputedStyle(e).boxShadow")
    assert rest != "none" and "rgba" in rest                       # a glow, with nobody hovering
    link.hover()
    page.wait_for_timeout(250)
    hover = link.evaluate("e => getComputedStyle(e).boxShadow")
    assert hover != rest


# ── two-page spread ─────────────────────────────────────────────────────────
def page_boxes(page, nums):
    expect(page.locator('.pdf-page-wrap[data-page="3"] canvas')).to_be_visible(timeout=15000)   # first batch is rendered in order
    page.wait_for_timeout(250)                                                                     # …and its layout has settled
    return {n: box(page, f'.pdf-page-wrap[data-page="{n}"]') for n in nums}


def test_spread_pairs_pages_side_by_side(page, site_base, seeded, page_errors):
    open_reader(page, site_base, seeded, settings={"pdfSpread": True})
    expect(page.locator(".pdf-spread")).to_have_count(2)            # [1,2] and [3,_]
    b = page_boxes(page, [1, 2, 3])
    assert b[1]["x"] < b[2]["x"] and abs(b[1]["y"] - b[2]["y"]) < 1   # facing pair, same top
    assert b[3]["y"] > b[1]["y"] + b[1]["h"] - 1                      # next spread is below
    assert abs(b[3]["x"] - b[1]["x"]) < 1                              # page 3 sits in the LEFT column, like page 1
    # two pages fit the pane
    assert b[2]["x"] + b[2]["w"] <= 1280 + 1
    assert page_errors == []


def test_cover_alone_puts_even_pages_on_the_left(page, site_base, seeded):
    open_reader(page, site_base, seeded, settings={"pdfSpread": True, "pdfSpreadCover": True})
    b = page_boxes(page, [1, 2, 3])
    assert b[2]["x"] < b[3]["x"] and abs(b[2]["y"] - b[3]["y"]) < 1   # 2 | 3 facing
    assert abs(b[1]["x"] - b[3]["x"]) < 1                              # cover shares the RIGHT column with 3
    assert b[1]["y"] < b[2]["y"]                                       # and sits alone above


def test_header_toggle_switches_layout_live_and_persists(page, site_base, seeded):
    open_reader(page, site_base, seeded)
    expect(page.locator(".pdf-spread")).to_have_count(0)
    expect(page.locator(".pdf-seg-text")).to_be_hidden()               # "Cover alone" only matters in a spread
    page.locator("button[title='Two-page spread']").click()
    expect(page.locator(".pdf-spread")).to_have_count(2)
    expect(page.locator(".pdf-seg-text")).to_be_visible()
    page.locator(".pdf-seg-text").click()
    page.wait_for_timeout(300)
    b = page_boxes(page, [2, 3])
    assert b[2]["x"] < b[3]["x"]
    page.wait_for_timeout(900)
    s = storage.read_mf_state(page)["settings"]
    assert s["pdfSpread"] is True and s["pdfSpreadCover"] is True
    page.locator("button[title='Single page']").click()
    expect(page.locator(".pdf-spread")).to_have_count(0)


def test_spread_keeps_reading_position_and_links_still_work(page, site_base, seeded):
    open_reader(page, site_base, seeded, settings={"pdfSpread": True})
    expect(page.locator('.pdf-page-wrap[data-page="1"] .pdf-link')).to_have_count(3, timeout=8000)
    page.locator('.pdf-page-wrap[data-page="1"] .pdf-link').nth(0).click()   # -> page 8 (not rendered yet)
    expect(page.locator('.pdf-page-wrap[data-page="8"] canvas')).to_be_visible(timeout=15000)
    nums = page.eval_on_selector_all(".pdf-spread .pdf-page-wrap", "els => els.map(e => +e.dataset.page)")
    assert nums == list(range(1, 9))                                   # rows built in order, none duplicated
    expect(page.locator("#pdf-link-back")).to_be_visible()


# ── collapsible extracted-text panel ────────────────────────────────────────
def drag_handle_to(page, x_target):
    h = box(page, "#pdf-text-sidebar-resize")
    cx, cy = h["x"] + h["w"] / 2, h["y"] + h["h"] / 2
    page.mouse.move(cx, cy)
    page.mouse.down()
    page.mouse.move((cx + x_target) / 2, cy, steps=4)
    page.mouse.move(x_target, cy, steps=4)
    page.mouse.up()


def test_dragging_the_bar_fully_right_collapses_to_a_pull_tab(page, site_base, seeded):
    open_reader(page, site_base, seeded)
    assert box(page, "#pdf-text-sidebar")["w"] > 300
    drag_handle_to(page, 1276)
    assert "collapsed" in page.locator("#pdf-text-sidebar").get_attribute("class")
    assert box(page, "#pdf-text-sidebar")["w"] < 2
    tab = page.locator("#pdf-text-sidebar-resize.collapsed")
    expect(tab).to_be_visible()
    tb = box(page, "#pdf-text-sidebar-resize")
    assert tb["x"] + tb["w"] > 1270 and tb["w"] >= 16                  # a small tab hugging the right edge
    assert page.evaluate("localStorage.getItem('scima_pdf_text_sidebar_collapsed')") == "1"


def test_pull_tab_click_restores_the_panel_at_its_old_width(page, site_base, seeded):
    open_reader(page, site_base, seeded)
    before = box(page, "#pdf-text-sidebar")["w"]
    drag_handle_to(page, 1276)
    assert box(page, "#pdf-text-sidebar")["w"] < 2
    page.locator("#pdf-text-sidebar-resize.collapsed").click()
    page.wait_for_timeout(150)
    assert "collapsed" not in page.locator("#pdf-text-sidebar").get_attribute("class")
    assert abs(box(page, "#pdf-text-sidebar")["w"] - before) < 2
    assert page.evaluate("localStorage.getItem('scima_pdf_text_sidebar_collapsed')") == "0"


def test_dragging_the_tab_left_reopens_and_small_drags_still_just_resize(page, site_base, seeded):
    open_reader(page, site_base, seeded)
    drag_handle_to(page, 1276)
    drag_handle_to(page, 800)                                           # out of the tab, ~480px wide
    w = box(page, "#pdf-text-sidebar")["w"]
    assert "collapsed" not in page.locator("#pdf-text-sidebar").get_attribute("class")
    assert 400 < w <= 720
    drag_handle_to(page, 1280 - 300)                                    # an ordinary resize does not collapse
    assert "collapsed" not in page.locator("#pdf-text-sidebar").get_attribute("class")
    assert 260 <= box(page, "#pdf-text-sidebar")["w"] <= 340


def test_collapsed_state_survives_reopening_the_reader(page, site_base, seeded):
    open_reader(page, site_base, seeded)
    drag_handle_to(page, 1276)
    page.locator("button", has_text="Close").first.click()
    page.locator(".source-item button", has_text="Read").first.click()
    expect(page.locator('.pdf-page-wrap[data-page="1"] canvas')).to_be_visible(timeout=15000)
    assert "collapsed" in page.locator("#pdf-text-sidebar").get_attribute("class")
    expect(page.locator("#pdf-text-sidebar-resize.collapsed")).to_be_visible()


# ── auto-load ───────────────────────────────────────────────────────────────
def test_autoload_renders_more_pages_when_scrolling_near_the_end(page, site_base, seeded, page_errors):
    open_reader(page, site_base, seeded, settings={"pdfAutoLoad": True})
    expect(page.locator(".pdf-load-more-btn")).to_have_count(0)        # no button to press
    count = lambda: page.locator(".pdf-page-wrap").count()
    page.wait_for_timeout(400)
    assert count() == 3                                                  # nothing auto-loads while the end is far
    for _ in range(12):
        page.evaluate("(() => { const b = document.querySelector('.pdf-page-wrap').parentElement; b.scrollTop = b.scrollHeight; })()")
        page.wait_for_timeout(700)
        if count() == 9:
            break
    assert count() == 9
    nums = page.eval_on_selector_all(".pdf-page-wrap", "els => els.map(e => +e.dataset.page)")
    assert nums == list(range(1, 10))                                    # in order, no duplicates
    assert page_errors == []


def test_autoload_off_keeps_the_button(page, site_base, seeded):
    open_reader(page, site_base, seeded)
    expect(page.locator(".pdf-load-more-btn")).to_have_count(1)
    page.evaluate("(() => { const b = document.querySelector('.pdf-page-wrap').parentElement; b.scrollTop = b.scrollHeight; })()")
    page.wait_for_timeout(900)
    assert page.locator(".pdf-page-wrap").count() == 3


# ── math recovery on import ─────────────────────────────────────────────────
EXTRACT_JS = """async ([url, ver]) => {
  const blob = await (await fetch(url)).blob();
  const file = new File([blob], 'm.pdf', { type: 'application/pdf' });
  const r = await extractFileText(file, ver ? { pdfTextVer: ver } : undefined);
  return { content: r.content, ver: r.pdfTextVer, offs: r.pdfPageOffsets || null };
}"""


def extract(page, site_base, seeded, ver=None, settings=None):
    seeded(mf_state=seedlib.make_mf_state(settings=settings))
    pages.goto_app(page, site_base, "/library/")
    return page.evaluate(EXTRACT_JS, [pdfgen.math_pdf_data_url(), ver])


def test_import_recovers_fraction_superscript_and_equation_number(page, site_base, seeded, page_errors):
    r = extract(page, site_base, seeded)
    assert r["ver"] == 2
    c = r["content"]
    assert "Consider the relation below." in c
    assert "$$y = \\frac{a}{b}$$ (1)" in c
    assert "$x^{2}$" in c
    assert "where $x^{2}$ is small." in c                               # prose around it untouched
    assert r["offs"] == [0, len(c)]                                      # one page: it spans the whole content
    assert page_errors == []


def test_import_math_recovery_can_be_switched_off(page, site_base, seeded):
    r = extract(page, site_base, seeded, settings={"pdfRecoverMath": False})
    assert r["ver"] == 1 and r["offs"] is None
    assert "$" not in r["content"] and "\\frac" not in r["content"]


def test_zip_reimport_can_force_the_legacy_algorithm(page, site_base, seeded):
    r = extract(page, site_base, seeded, ver=1)                          # what an export without pdfTextVer implies
    assert r["ver"] == 1 and "$" not in r["content"]


def test_reader_sidebar_is_sliced_from_stored_content(page, site_base, seeded):
    r = extract(page, site_base, seeded)
    src_extra = {"content": r["content"], "pdfTextVer": 2, "pdfPageOffsets": r["offs"]}
    open_reader(page, site_base, seeded, source_extra=src_extra, data_url=pdfgen.math_pdf_data_url())
    expect(page.locator(".pdf-text-page-content").first).to_contain_text("\\frac{a}{b}")
    shown = page.locator(".pdf-text-page-content").first.inner_text()
    assert shown.strip() == r["content"].strip()


# ── settings ────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("label,key,default", [
    ("Auto-load PDF Pages", "pdfAutoLoad", False),
    ("Two-Page Spread", "pdfSpread", False),
    ("Cover Page Alone", "pdfSpreadCover", False),
    ("Recover Math from PDFs", "pdfRecoverMath", True),
])
def test_settings_toggles(page, site_base, seeded, label, key, default):
    seeded(mf_state=seedlib.make_mf_state())
    pages.goto_app(page, site_base, "/settings/")
    toggle = page.locator(".toggle-row", has_text=label).locator("button.toggle")
    assert toggle.get_attribute("aria-checked") == str(default).lower()
    toggle.click()
    page.wait_for_timeout(900)
    assert storage.read_mf_state(page)["settings"][key] is (not default)


# ── mobile ──────────────────────────────────────────────────────────────────
def test_spread_is_ignored_and_controls_hidden_on_phone_width(page, site_base, seeded):
    page.set_viewport_size({"width": 390, "height": 800})
    open_reader(page, site_base, seeded, settings={"pdfSpread": True})
    expect(page.locator(".pdf-seg")).to_be_hidden()
    assert page.locator(".pdf-spread").count() == 0                     # saved preference does not force two pages onto a phone
    expect(page.locator('.pdf-page-wrap[data-page="3"] canvas')).to_be_visible(timeout=15000)
    b = {n: box(page, f'.pdf-page-wrap[data-page="{n}"]') for n in (1, 2)}
    assert b[2]["y"] > b[1]["y"]                                         # stacked, not side by side
