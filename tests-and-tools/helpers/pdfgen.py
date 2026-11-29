"""Tiny stdlib-only PDF writer for reader tests (no reportlab dependency).

`make_linked_pdf()` emits a letter-size PDF whose pages carry *internal link
annotations* in the three flavours real papers use, so the library reader's
link layer can be exercised end to end:

  * named destination via /Dest (name resolved through the catalog /Dests dict)
  * explicit destination array  [page /XYZ left top zoom]
  * a /GoTo action pointing at a named destination (what LaTeX hyperref emits)

Layout (all pages 612x792 pt; PDF y runs bottom-up):

  page 1   "See Eq. (2)"      link  -> named dest `eq2`      -> page 8, y=400
           "see Fig. 1"       link  -> explicit XYZ          -> page 5, y=600
           "Section 3"        link  -> /GoTo action `sec3`   -> page 2, y=700
  page 2..9  a heading + filler; page 8 carries the "Equation (2)" target text
"""
from __future__ import annotations

import base64

PAGE_W, PAGE_H = 612, 792

# name -> (1-based page, y in PDF user space)
NAMED_DESTS = {"eq2": (8, 400), "sec3": (2, 700)}
EXPLICIT_DEST = (5, 600)

# link rects on page 1 as (llx, lly, urx, ury) in PDF user space
LINK_EQ2 = (100, 640, 190, 656)
LINK_FIG1 = (100, 600, 190, 616)
LINK_SEC3 = (100, 560, 190, 576)


def _esc(t: str) -> str:
    return t.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_linked_pdf(num_pages: int = 9) -> bytes:
    assert num_pages >= 8, "targets live on pages up to 8"
    objs: dict[int, bytes] = {}
    font_id = 3
    first_page_id = 4
    page_ids = [first_page_id + i * 2 for i in range(num_pages)]  # page, content pairs

    def page_ref(n: int) -> str:
        return f"{page_ids[n - 1]} 0 R"

    objs[1] = b"<< /Type /Catalog /Pages 2 0 R /Dests << " + " ".join(
        f"/{name} [{page_ref(pg)} /XYZ 72 {y} null]" for name, (pg, y) in NAMED_DESTS.items()
    ).encode() + b" >> >>"
    objs[2] = (f"<< /Type /Pages /Count {num_pages} /Kids ["
               + " ".join(f"{i} 0 R" for i in page_ids) + "] >>").encode()
    objs[font_id] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"

    annot_base = first_page_id + num_pages * 2

    def annot(rect, extra: str) -> bytes:
        r = " ".join(str(v) for v in rect)
        return (f"<< /Type /Annot /Subtype /Link /Rect [{r}] /Border [0 0 0] {extra} >>").encode()

    # annotation objects (page 1 only)
    objs[annot_base] = annot(LINK_EQ2, "/Dest /eq2")
    pg, y = EXPLICIT_DEST
    objs[annot_base + 1] = annot(LINK_FIG1, f"/Dest [{page_ref(pg)} /XYZ 72 {y} null]")
    objs[annot_base + 2] = annot(LINK_SEC3, "/A << /S /GoTo /D /sec3 >>")

    for n in range(1, num_pages + 1):
        pid, cid = page_ids[n - 1], page_ids[n - 1] + 1
        lines = [f"BT /F1 20 Tf 72 740 Td ({_esc(f'Page {n} heading')}) Tj ET"]
        if n == 1:
            lines += [
                "BT /F1 12 Tf 72 700 Td (Links on this page:) Tj ET",
                "BT /F1 12 Tf 100 644 Td (See Eq. \\(2\\)) Tj ET",
                "BT /F1 12 Tf 100 604 Td (see Fig. 1) Tj ET",
                "BT /F1 12 Tf 100 564 Td (Section 3) Tj ET",
            ]
        if n == 8:
            lines.append("BT /F1 16 Tf 72 400 Td (Equation \\(2\\): E = mc^2) Tj ET")
        if n == 5:
            lines.append("BT /F1 16 Tf 72 600 Td (Figure 1 target) Tj ET")
        if n == 2:
            lines.append("BT /F1 16 Tf 72 700 Td (Section 3 target) Tj ET")
        stream = "\n".join(lines).encode()
        objs[cid] = b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream"
        annots = ""
        if n == 1:
            annots = f" /Annots [{annot_base} 0 R {annot_base + 1} 0 R {annot_base + 2} 0 R]"
        objs[pid] = (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_W} {PAGE_H}] "
                     f"/Resources << /Font << /F1 {font_id} 0 R >> >> "
                     f"/Contents {cid} 0 R{annots} >>").encode()

    out = bytearray(b"%PDF-1.4\n")
    offsets: dict[int, int] = {}
    for oid in sorted(objs):
        offsets[oid] = len(out)
        out += f"{oid} 0 obj\n".encode() + objs[oid] + b"\nendobj\n"
    xref_at = len(out)
    size = max(objs) + 1
    out += f"xref\n0 {size}\n".encode() + b"0000000000 65535 f \n"
    for oid in range(1, size):
        out += f"{offsets[oid]:010d} 00000 n \n".encode()
    out += (f"trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n").encode()
    return bytes(out)


def linked_pdf_data_url(num_pages: int = 9) -> str:
    return "data:application/pdf;base64," + base64.b64encode(make_linked_pdf(num_pages)).decode()


# ── maths fixture ────────────────────────────────────────────────────────────
def _assemble(objs: dict) -> bytes:
    out = bytearray(b"%PDF-1.4\n")
    offsets: dict[int, int] = {}
    for oid in sorted(objs):
        offsets[oid] = len(out)
        out += f"{oid} 0 obj\n".encode() + objs[oid] + b"\nendobj\n"
    xref_at = len(out)
    size = max(objs) + 1
    out += f"xref\n0 {size}\n".encode() + b"0000000000 65535 f \n"
    for oid in range(1, size):
        out += f"{offsets[oid]:010d} 00000 n \n".encode()
    out += (f"trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n").encode()
    return bytes(out)


def make_math_pdf() -> bytes:
    """One page laid out the way typeset maths is: separate positioned runs, a drawn fraction bar.

        Consider the relation below.
                         a
                  y  =  ---                 (1)
                         b
        where x² is small.

    Expected recovery: a display line  $$y = \\frac{a}{b}$$ (1)  and inline  $x^{2}$.
    """
    def t(x, y, size, s):
        return f"BT /F1 {size} Tf {x} {y} Td ({_esc(s)}) Tj ET"
    lines = [
        t(72, 700, 12, "Consider the relation below."),
        t(250, 393.5, 12, "y"), t(262, 393.5, 12, "="),
        t(300, 400, 12, "a"), t(300, 386, 12, "b"),
        "0.5 w 296 396.5 m 308 396.5 l S",                    # the fraction bar: a stroked rule, not text
        t(480, 393.5, 12, "(1)"),
        t(72, 340, 12, "where"), t(106, 340, 12, "x"), t(112.5, 344.5, 8.5, "2"), t(122, 340, 12, "is small."),
    ]
    stream = "\n".join(lines).encode()
    objs = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: b"<< /Type /Pages /Count 1 /Kids [4 0 R] >>",
        3: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        4: (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_W} {PAGE_H}] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>").encode(),
        5: b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
    }
    return _assemble(objs)


def math_pdf_data_url() -> str:
    return "data:application/pdf;base64," + base64.b64encode(make_math_pdf()).decode()
