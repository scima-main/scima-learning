"""Library: importing SMgen study sheets (.smgen.json → PDF, in the browser).

Runs against the unminified source (`site_base`): lib/smgen.min.js is lazy-loaded when such a
file is picked, the sheet becomes an ordinary PDF source (type 'pdf', hasPdf, pdf_blob_<id>),
and the reader renders it.
"""
import json

import pytest
from playwright.sync_api import expect

from helpers import pages, storage

pytestmark = [pytest.mark.library]

SHEET = {
    "smgen": "1.0",
    "requires": ["core", "presets:study"],
    "meta": {"title": "Mitochondria Cram"},
    "fit": {"targetPages": 1},
    "blocks": [
        {"type": "heading", "text": "Powerhouse of the cell"},
        {"type": "bullets", "items": ["ATP synthase lives on the inner membrane", "Krebs cycle runs in the matrix"]},
    ],
}


def _payload(name, doc):
    return {"name": name, "mimeType": "application/json",
            "buffer": json.dumps(doc).encode("utf-8")}


def _open_add_source(page, site_base, seeded):
    seeded("preset:empty")
    pages.goto_app(page, site_base, "/library/")
    page.get_by_role("button", name="Add Source").click()
    pages.expect_modal(page, "Add Source Text")
    modal = pages.modal(page)
    modal.locator("select").select_option("file")
    return modal


def test_add_source_converts_smgen_to_pdf(page, site_base, seeded, page_errors):
    modal = _open_add_source(page, site_base, seeded)
    modal.locator("input[type=file]").set_input_files(_payload("cram.smgen.json", SHEET))
    expect(modal).to_contain_text("SMgen sheet → 1 page PDF", timeout=15000)
    # title is prefilled from meta.title when the field is empty
    expect(modal.locator("input[placeholder^='e.g. Of Mice and Men']")).to_have_value("Mitochondria Cram")
    modal.get_by_role("button", name="Add Source").click()
    expect(page.locator("#view-library .source-name", has_text="Mitochondria Cram")).to_be_visible(timeout=8000)

    page.wait_for_timeout(1200)
    mf = storage.read_mf_state(page)
    src = next(s for s in mf["sources"] if s["name"] == "Mitochondria Cram")
    assert src["hasPdf"] is True
    assert "ATP synthase" in src["content"] and "Krebs cycle" in src["content"]
    blob = page.evaluate("k => Object.keys(localStorage).filter(x => x.startsWith('pdf_blob_'))", None)
    assert any(src["id"] in k for k in blob)

    # …and the reader draws the generated PDF
    page.locator(".source-item button", has_text="Read").first.click()
    expect(page.locator('.pdf-page-wrap[data-page="1"] canvas')).to_be_visible(timeout=15000)
    assert page_errors == []


def test_add_source_shows_schema_errors(page, site_base, seeded):
    modal = _open_add_source(page, site_base, seeded)
    bad = {"smgen": "1.0", "blocks": [{"type": "definitely-not-a-block"}]}
    modal.locator("input[type=file]").set_input_files(_payload("bad.smgen.json", bad))
    expect(modal.locator(".error-msg")).to_contain_text("unknown block type", timeout=15000)
    expect(modal.locator(".error-msg")).to_contain_text("/blocks/0/type")
    # a failed pick must not leave anything importable behind
    modal.locator("input[placeholder^='e.g. Of Mice and Men']").fill("Nope")
    modal.get_by_role("button", name="Add Source").click()
    expect(page.locator("#toast")).to_contain_text("No content found")


def test_add_source_rejects_unparseable_json(page, site_base, seeded):
    modal = _open_add_source(page, site_base, seeded)
    modal.locator("input[type=file]").set_input_files(
        {"name": "broken.smgen.json", "mimeType": "application/json", "buffer": b"{not json"})
    expect(modal.locator(".error-msg")).to_contain_text("Could not read file", timeout=15000)


def test_import_source_modal_accepts_smgen(page, site_base, seeded, page_errors):
    seeded("preset:empty")
    pages.goto_app(page, site_base, "/library/")
    page.get_by_role("button", name="Import").first.click()
    pages.expect_modal(page, "Import Source")
    modal = pages.modal(page)
    modal.get_by_text("Or import individual files manually").click()
    modal.locator("input[type=file][accept*='smgen']").set_input_files(_payload("sheet.smgen.json", SHEET))
    expect(modal).to_contain_text("SMgen sheet converted to PDF", timeout=15000)
    modal.get_by_role("button", name="Import", exact=True).click()
    expect(page.locator("#view-library .source-name", has_text="Mitochondria Cram")).to_be_visible(timeout=8000)
    page.wait_for_timeout(1200)          # debounced save
    mf = storage.read_mf_state(page)
    src = next(s for s in mf["sources"] if s["name"] == "Mitochondria Cram")
    assert src["type"] == "pdf" and src["hasPdf"] is True and "Krebs" in src["content"]
    assert page_errors == []
