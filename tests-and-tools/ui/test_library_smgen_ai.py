"""Library → Add Source → ✨ AI Cram Sheet pill tab (copy prompt → paste JSON reply → PDF).

Runs against the unminified source (`site_base`). The "AI" is simulated by pasting replies a chat
model could plausibly produce (fenced, chatty, wrong, over-long).
"""
import json
import re

import pytest
from playwright.sync_api import expect

from helpers import pages, storage

pytestmark = [pytest.mark.library]

GOOD = {
    "smgen": "1.0",
    "requires": ["core", "presets:study", "graphics:auto", "data"],
    "meta": {"title": "Photosynthesis Cram"},
    "theme": {"preset": "cram"},
    "page": {"size": "a4", "margins": "10mm", "columns": 3, "gutter": "4mm"},
    "fit": {"targetPages": 1, "fill": True, "onOverflow": "drop"},
    "answers": {"policy": "inline"},
    "blocks": [
        {"type": "heading", "text": "Photosynthesis", "layout": {"span": "full", "priority": 1}},
        {"type": "summaryBox", "items": ["6CO2 + 6H2O → C6H12O6 + 6O2", "Light reactions then Calvin cycle"], "layout": {"span": "full", "priority": 1}},
        {"type": "terms", "items": ["Stroma | fluid-filled space of the chloroplast", "Thylakoid | membrane disc holding chlorophyll"]},
        {"type": "qa", "items": ["Where is chlorophyll? | Thylakoid membranes"], "layout": {"priority": 4}},
    ],
}


def fenced(doc, chatter=True):
    body = "```json\n" + json.dumps(doc, indent=2) + "\n```"
    return ("Sure! Here is your cram sheet:\n\n" + body + "\n\nHope that helps — good luck!") if chatter else body


def open_sheet_tab(page, site_base, seeded, perms=True):
    if perms:
        page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    seeded("preset:empty")
    pages.goto_app(page, site_base, "/library/")
    page.get_by_role("button", name="Add Source").click()
    pages.expect_modal(page, "Add Source Text")
    modal = pages.modal(page)
    modal.get_by_role("button", name="AI Cram Sheet").click()
    expect(modal.get_by_role("button", name="Copy Prompt")).to_be_visible()
    return modal


def paste_and_build(modal, text):
    modal.get_by_label("The AI’s JSON reply").fill(text)
    modal.get_by_role("button", name="Build Cram Sheet").click()


def test_pill_tabs_switch_panes(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    expect(modal.get_by_role("button", name="Add Source", exact=True)).to_be_hidden()   # classic pane hidden
    modal.get_by_role("button", name="Text / File").click()
    expect(modal.get_by_role("button", name="Add Source", exact=True)).to_be_visible()
    expect(modal.get_by_role("button", name="Copy Prompt")).to_be_hidden()


def test_copy_prompt_needs_a_topic(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    modal.get_by_role("button", name="Copy Prompt").click()
    expect(page.locator("#toast")).to_contain_text("Describe the topic first")


def test_copy_prompt_contains_manual_and_request(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    modal.get_by_label("Topic or notes for the cram sheet").fill("Krebs cycle and the electron transport chain")
    modal.get_by_label("Page budget").select_option("3")
    modal.get_by_label("Paper size").select_option("letter")
    modal.get_by_placeholder("e.g. AQA A-level").fill("UK spelling")
    modal.get_by_role("button", name="Copy Prompt").click()
    expect(page.locator("#toast")).to_contain_text("Prompt copied")
    clip = page.evaluate("navigator.clipboard.readText()")
    assert "SMgen cram-sheet author" in clip and "## Worked example" in clip      # the manual
    assert "## THIS REQUEST" in clip                                            # the request block
    assert '"targetPages":3' in clip and "US Letter" in clip and "UK spelling" in clip
    assert "Krebs cycle and the electron transport chain" in clip
    assert "150-210 one-line items" in clip                                     # 3 pages x 50-70


def test_prompt_worked_example_is_valid_smgen(page, site_base, seeded):
    """The example shipped inside the prompt must always validate and fit its own page budget."""
    open_sheet_tab(page, site_base, seeded)
    res = page.evaluate("""async () => {
        const md = await (await fetch('../shared/smgen-llm-prompt.md')).text();
        const m = md.match(/## Worked example[^\\n]*\\n```json\\n([\\s\\S]*?)\\n```/);
        await ensureSmgenLib();
        const v = SMgen.validate(m[1]); const r = SMgen.render(m[1]);
        return { ok: v.ok, diags: v.diagnostics, pages: r.pages, written: r.written };
    }""")
    assert res["ok"] and res["written"] and res["pages"] == 1, res


def test_build_from_chatty_fenced_reply_and_add_to_library(page, site_base, seeded, page_errors):
    modal = open_sheet_tab(page, site_base, seeded)
    paste_and_build(modal, fenced(GOOD))
    expect(modal).to_contain_text("✓ 1 page", timeout=15000)
    expect(modal.locator(".smgen-preview-canvas")).to_be_visible(timeout=15000)
    expect(modal.get_by_placeholder("e.g. Cellular Respiration")).to_have_value("Photosynthesis Cram")
    modal.get_by_role("button", name="Add to Library").click()
    expect(page.locator("#view-library .source-name", has_text="Photosynthesis Cram")).to_be_visible(timeout=10000)
    page.wait_for_timeout(1200)
    src = next(s for s in storage.read_mf_state(page)["sources"] if s["name"] == "Photosynthesis Cram")
    assert src["type"] == "pdf" and src["hasPdf"] is True
    assert "Thylakoid" in src["content"] and "Light reactions" in src["content"]
    page.locator(".source-item button", has_text="Read").first.click()
    expect(page.locator('.pdf-page-wrap[data-page="1"] canvas')).to_be_visible(timeout=15000)
    assert page_errors == []


def test_unfenced_json_with_trailing_commas_is_tolerated(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    sloppy = json.dumps(GOOD, indent=1).replace('"Photosynthesis"\n', '"Photosynthesis",\n').replace("\n }\n ]", "\n },\n ],")
    paste_and_build(modal, "Here you go: " + sloppy + " cheers")
    expect(modal).to_contain_text("✓ 1 page", timeout=15000)


def test_schema_error_lists_paths_and_copies_fix_request(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    bad = json.loads(json.dumps(GOOD))
    bad["blocks"].append({"type": "table", "rows": []})
    bad["blocks"].append({"type": "comparison", "cols": ["A", "B"], "rows": [{"feature": "f", "values": ["x"]}]})
    paste_and_build(modal, fenced(bad))
    err = modal.locator(".error-msg")
    expect(err).to_contain_text("unknown block type 'table'", timeout=15000)
    expect(err).to_contain_text("/blocks/4")
    expect(modal.locator(".success-badge")).to_be_hidden()
    modal.get_by_role("button", name="Copy fix request for the AI").click()
    clip = page.evaluate("navigator.clipboard.readText()")
    assert "failed validation" in clip and "/blocks/4" in clip and "COMPLETE corrected document" in clip


def test_non_json_reply_is_explained(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    paste_and_build(modal, "I'm sorry, I can't help with that.")
    expect(modal.locator(".error-msg")).to_contain_text("No JSON object found", timeout=10000)
    paste_and_build(modal, '{"smgen": "1.0" "blocks": []}')                        # balanced but malformed (missing comma)
    expect(modal.locator(".error-msg")).to_contain_text("not valid JSON", timeout=10000)


def test_truncated_reply_is_detected_and_fix_request_asks_for_resend(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    cut = "```json\n" + json.dumps(GOOD, indent=2)[:-60]                              # no closing fence, ends mid-document
    paste_and_build(modal, cut)
    expect(modal.locator(".error-msg")).to_contain_text("looks cut off", timeout=10000)
    modal.get_by_role("button", name="Copy fix request for the AI").click()
    clip = page.evaluate("navigator.clipboard.readText()")
    assert "cut off" in clip and "COMPLETE SMgen document" in clip


def test_overlong_sheet_builds_a_draft_and_offers_a_fix_request(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    big = json.loads(json.dumps(GOOD))
    big["blocks"] += [{"type": "terms", "layout": {"priority": (i % 5) + 1},
                       "items": [f"Term {i}.{j} | a definition of moderate length that spans a line or so {j}" for j in range(6)]}
                      for i in range(40)]
    paste_and_build(modal, fenced(big))
    expect(modal).to_contain_text("does not fit 1 page", timeout=20000)
    expect(modal.get_by_role("button", name="Add to Library")).to_be_visible()      # the draft is usable
    modal.get_by_role("button", name="Copy fix request for the AI").click()
    clip = page.evaluate("navigator.clipboard.readText()")
    assert "does not fit the page budget" in clip and "Do NOT raise the page budget" in clip


def test_downloads_pdf_and_editable_source(page, site_base, seeded):
    modal = open_sheet_tab(page, site_base, seeded)
    paste_and_build(modal, fenced(GOOD, chatter=False))
    expect(modal).to_contain_text("✓ 1 page", timeout=15000)
    with page.expect_download() as d:
        modal.get_by_role("button", name=".smgen.json").click()
    dl = d.value
    assert dl.suggested_filename.endswith(".smgen.json")
    saved = json.loads(open(dl.path(), encoding="utf-8").read())
    assert saved["meta"]["title"] == "Photosynthesis Cram"
    with page.expect_download() as d2:
        modal.get_by_role("button", name="PDF", exact=True).click()
    assert d2.value.suggested_filename.endswith(".pdf")
    # the exported source round-trips through the existing .smgen.json import path
    assert re.match(r"^Photosynthesis", dl.suggested_filename)
