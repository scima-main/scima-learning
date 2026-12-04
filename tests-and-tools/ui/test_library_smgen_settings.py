"""Settings → SMgen Sheets: theme sync + rendering overrides, and their effect on the Library's SMgen import.

Settings panel: toggles persist to state.settings.smgenRender, invalid padding is not saved.
Library: the prefs reach SMgen.render (theme from the live CSS vars), default behaviour is untouched,
and layout overrides that break a sheet's page budget fall back instead of producing a draft.
"""
import json

import pytest
from playwright.sync_api import expect

from helpers import pages

pytestmark = [pytest.mark.library]

SHEET = {
    "smgen": "1.0", "requires": ["core", "presets:study"], "meta": {"title": "Tight Sheet"},
    "fit": {"targetPages": 1}, "page": {"columns": 3},
    "blocks": [{"type": "heading", "text": "Tight"},
               {"type": "bullets", "items": [f"Item number {i} with a few extra words to wrap" for i in range(70)]}],
}
DARK = {"bg": "#0B0F14", "surface": "#121A24", "text": "#FFFFFF", "muted": "#B8C7D9", "blue": "#5BCEFA", "pink": "#F5A9B8"}

# The bundle's exports are getter-only, so swap window.SMgen for a plain copy whose render() records its options.
SPY = """async () => {
  await ensureSmgenLib();
  window.__calls = [];
  const orig = window.SMgen, copy = Object.assign({}, orig);
  copy.render = (input, o) => { const r = orig.render(input, o); window.__calls.push({ o: JSON.parse(JSON.stringify(o || {})), ok: !!r.pdf, appearance: r.report && r.report.appearance || null }); return r; };
  window.SMgen = copy;
}"""


def _payload():
    return {"name": "tight.smgen.json", "mimeType": "application/json", "buffer": json.dumps(SHEET).encode()}


def _import(page, site_base, seeded, smgen_render=None, theme=None):
    seeded("preset:empty")
    pages.goto_app(page, site_base, "/library/")
    if theme:
        page.evaluate("t => { state.settings.theme = t; applyThemeVars(state.settings.theme); }", theme)
    page.evaluate("s => { state.settings.smgenRender = s; }", smgen_render)
    page.evaluate(SPY)
    page.get_by_role("button", name="Add Source").click()
    pages.expect_modal(page, "Add Source Text")
    modal = pages.modal(page)
    modal.locator("select").select_option("file")
    modal.locator("input[type=file]").set_input_files(_payload())
    expect(modal).to_contain_text("SMgen sheet →", timeout=20000)
    return modal, page.evaluate("() => window.__calls")


def test_settings_panel_persists_toggle_and_rejects_bad_padding(page, site_base, seeded, page_errors):
    seeded("preset:empty")
    pages.goto_app(page, site_base, "/settings/")
    card = page.locator("[data-settings-panel='smgen']")
    expect(card).to_be_visible()
    card.get_by_role("switch", name="Match my SCIMA theme").click()
    assert page.evaluate("() => state.settings.smgenRender.themeSync.enabled") is True
    card.get_by_role("switch", name="Override sheet layout").click()
    pad = card.get_by_label("Box padding (mm)")
    pad.fill("3")
    assert page.evaluate("() => state.settings.smgenRender.overrides.page.boxPadding") == "3mm"
    pad.fill("99")                                   # out of range: not stored, previous value kept
    assert page.evaluate("() => state.settings.smgenRender.overrides.page.boxPadding") == "3mm"
    card.get_by_label("Preset").select_option("fast")
    assert page.evaluate("() => state.settings.smgenRender.performance.preset") == "fast"
    page.wait_for_timeout(900)                       # debounced save (~600 ms)
    mf = page.evaluate("() => JSON.parse(localStorage.getItem('mf_state')).settings.smgenRender")
    assert mf["themeSync"]["enabled"] is True and mf["performance"]["preset"] == "fast"
    card.get_by_role("button", name="Reset SMgen settings").click()
    assert page.evaluate("() => state.settings.smgenRender.themeSync.enabled") is False


def test_defaults_leave_render_options_untouched(page, site_base, seeded, page_errors):
    _, calls = _import(page, site_base, seeded, smgen_render=None)
    assert calls and all(c["o"] == {} for c in calls)


def test_theme_sync_reaches_engine_with_live_theme(page, site_base, seeded, page_errors):
    _, calls = _import(page, site_base, seeded, theme=DARK,
                       smgen_render={"themeSync": {"enabled": True, "paper": "theme"}})
    first = calls[0]
    assert first["o"]["themeSync"] == {"paper": "theme"}
    ts = first["appearance"]["themeSync"]
    assert ts["applied"] is True and ts["source"] == "css-vars" and ts["palette"]["paper"] == "#0b0f14"


def test_layout_overrides_that_break_the_page_budget_fall_back(page, site_base, seeded, page_errors):
    modal, calls = _import(page, site_base, seeded, theme=DARK, smgen_render={
        "themeSync": {"enabled": True, "paper": "white"},
        "overrides": {"enabled": True, "page": {"columns": 1, "margins": "40mm"}}})
    assert calls[0]["o"]["overrides"]["page"]["margins"] == "40mm" and calls[0]["ok"] is False
    assert calls[1]["ok"] is True and "overrides" not in calls[1]["o"] and calls[1]["o"]["themeSync"]["paper"] == "white"
    expect(modal).not_to_contain_text("draft")       # a preference must not turn a valid sheet into a draft import
