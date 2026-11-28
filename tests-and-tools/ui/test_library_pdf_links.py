"""Library reader: internal PDF links (equation / figure / section redirects).

A generated 9-page PDF (helpers/pdfgen.py) carries three link annotations on
page 1 — named /Dest, explicit XYZ array, and a /GoTo action. The reader only
renders 3 pages up front, so jumping to page 8 also proves link jumps render
forward on demand. Runs against the unminified source (`site_base`).
"""
import pytest
from playwright.sync_api import expect

import seed as seedlib
from helpers import pages, pdfgen

pytestmark = [pytest.mark.library]

SRC_ID = "src_pdf_links"
PAGE_H = pdfgen.PAGE_H


def open_pdf_reader(page, site_base, seeded):
    src = seedlib.make_source("Linked paper.pdf", "Page 1 text", source_id=SRC_ID,
                              type="pdf")
    src["hasPdf"] = True
    seeded(mf_state=seedlib.make_mf_state(sources=[src]),
           extra={f"pdf_blob_{SRC_ID}": pdfgen.linked_pdf_data_url()})
    pages.goto_app(page, site_base, "/library/")
    page.locator(".source-item button", has_text="Read").first.click()
    expect(page.locator('.pdf-page-wrap[data-page="1"] canvas')).to_be_visible(timeout=15000)
    # hotspots are added right after the first canvas finishes rendering
    expect(page.locator('.pdf-page-wrap[data-page="1"] .pdf-link')).to_have_count(3, timeout=8000)


def reference_line_offset(page, pg, y_pdf):
    """Pixels between the target's on-screen y and the reader's 25% reference line."""
    return page.evaluate(
        """([pg, yPdf, pageH]) => {
          const body = document.querySelector('.pdf-page-wrap').parentElement;
          const wrap = body.querySelector(`.pdf-page-wrap[data-page="${pg}"]`);
          const c = body.getBoundingClientRect(), w = wrap.getBoundingClientRect();
          const targetY = w.top + ((pageH - yPdf) / pageH) * w.height;
          return targetY - (c.top + c.height * 0.25);
        }""", [pg, y_pdf, PAGE_H])


def test_link_hotspots_overlay_the_link_text(page, site_base, seeded, page_errors):
    open_pdf_reader(page, site_base, seeded)
    geo = page.evaluate("""() => {
      const wrap = document.querySelector('.pdf-page-wrap[data-page="1"]');
      const w = wrap.getBoundingClientRect();
      const l = wrap.querySelector('.pdf-link').getBoundingClientRect();
      return { l: (l.left - w.left) / w.width, t: (l.top - w.top) / w.height,
               w: l.width / w.width, h: l.height / w.height };
    }""")
    llx, lly, urx, ury = pdfgen.LINK_EQ2
    assert geo["l"] == pytest.approx(llx / pdfgen.PAGE_W, abs=0.004)
    assert geo["t"] == pytest.approx((PAGE_H - ury) / PAGE_H, abs=0.004)
    assert geo["w"] == pytest.approx((urx - llx) / pdfgen.PAGE_W, abs=0.004)
    assert geo["h"] == pytest.approx((ury - lly) / PAGE_H, abs=0.004)
    assert page_errors == []


def test_named_dest_jumps_to_unrendered_page_and_back_returns(page, site_base, seeded, page_errors):
    open_pdf_reader(page, site_base, seeded)
    assert page.locator('.pdf-page-wrap[data-page="8"]').count() == 0   # not rendered yet
    back = page.locator("#pdf-link-back")
    expect(back).to_be_hidden()

    page.locator('.pdf-page-wrap[data-page="1"] .pdf-link').nth(0).click()   # → eq2 (p8, y=400)

    expect(page.locator('.pdf-page-wrap[data-page="8"] canvas')).to_be_visible(timeout=15000)
    expect(page.locator('.pdf-page-wrap[data-page="8"] .pdf-link-flash')).to_be_attached()
    expect(back).to_be_visible()
    page.wait_for_timeout(200)
    assert abs(reference_line_offset(page, 8, 400)) < 4

    # no page rendered twice, and the remaining page still offers "Load more"
    nums = page.eval_on_selector_all(".pdf-page-wrap", "els => els.map(e => e.dataset.page)")
    assert nums == [str(i) for i in range(1, 9)]
    expect(page.locator(".pdf-load-more-btn")).to_contain_text("1 more page")

    back.click()
    expect(back).to_be_hidden()
    page.wait_for_timeout(200)
    top_page = page.evaluate("""() => {
      const body = document.querySelector('.pdf-page-wrap').parentElement;
      const c = body.getBoundingClientRect(), ref = c.top + c.height * 0.25;
      for (const w of body.querySelectorAll('.pdf-page-wrap')) {
        if (w.getBoundingClientRect().bottom >= ref) return +w.dataset.page;
      } return -1; }""")
    assert top_page == 1
    assert page_errors == []


def test_explicit_dest_and_goto_action_links(page, site_base, seeded):
    open_pdf_reader(page, site_base, seeded)
    links = page.locator('.pdf-page-wrap[data-page="1"] .pdf-link')

    links.nth(1).click()                                   # explicit XYZ → page 5, y=600
    expect(page.locator('.pdf-page-wrap[data-page="5"] canvas')).to_be_visible(timeout=15000)
    page.wait_for_timeout(200)
    assert abs(reference_line_offset(page, 5, 600)) < 4

    page.locator("#pdf-link-back").click()
    page.wait_for_timeout(150)
    links.nth(2).click()                                   # /GoTo action → page 2, y=700
    expect(page.locator('.pdf-page-wrap[data-page="2"] .pdf-link-flash')).to_be_attached()
    page.wait_for_timeout(200)
    assert abs(reference_line_offset(page, 2, 700)) < 4


def test_alt_left_goes_back_and_stack_counts(page, site_base, seeded):
    open_pdf_reader(page, site_base, seeded)
    links = page.locator('.pdf-page-wrap[data-page="1"] .pdf-link')
    links.nth(2).click()                                   # → page 2
    expect(page.locator("#pdf-link-back")).to_be_visible()
    # follow a second hop from the page-1 hotspot again after scrolling back up is
    # not possible without going back, so assert the single-entry label first
    expect(page.locator("#pdf-link-back .pdf-link-back-label")).to_have_text("Back")
    page.keyboard.press("Alt+ArrowLeft")
    expect(page.locator("#pdf-link-back")).to_be_hidden()


def test_hotspots_follow_zoom(page, site_base, seeded):
    open_pdf_reader(page, site_base, seeded)
    ratio = """() => {
      const wrap = document.querySelector('.pdf-page-wrap[data-page="1"]');
      const w = wrap.getBoundingClientRect();
      const l = wrap.querySelector('.pdf-link').getBoundingClientRect();
      return [w.width, (l.left - w.left) / w.width, (l.top - w.top) / w.height];
    }"""
    before = page.evaluate(ratio)
    page.locator("button[title='Zoom in']").click()
    page.wait_for_timeout(500)                              # instant css resize + re-rasterise
    after = page.evaluate(ratio)
    assert after[0] > before[0] * 1.1                       # actually zoomed
    assert after[1] == pytest.approx(before[1], abs=0.002)
    assert after[2] == pytest.approx(before[2], abs=0.002)
    page.locator('.pdf-page-wrap[data-page="1"] .pdf-link').nth(0).click()
    expect(page.locator('.pdf-page-wrap[data-page="8"] canvas')).to_be_visible(timeout=15000)
    page.wait_for_timeout(200)
    assert abs(reference_line_offset(page, 8, 400)) < 4
