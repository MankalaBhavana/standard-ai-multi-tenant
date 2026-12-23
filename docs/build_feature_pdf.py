"""Build docs/feature.pdf from docs/feature.md.

Run after every feature change:  python docs/build_feature_pdf.py

Supports "#" title, "##" section, "###" sub-section, "- " bullets and paragraphs.
The PDF uses a built-in font, so keep the text to Latin-1 characters (write "Rs." rather than the rupee sign).
"""
from datetime import date
from pathlib import Path

from fpdf import FPDF

DOCS = Path(__file__).resolve().parent
NAVY = (27, 58, 90)


class FeaturePDF(FPDF):
    def footer(self):
        self.set_y(-14)
        self.set_font("helvetica", size=8)
        self.set_text_color(120, 130, 145)
        self.cell(0, 8, f"Updated {date.today():%d %b %Y}    |    Page {self.page_no()} of {{nb}}", align="C")


def build() -> Path:
    pdf = FeaturePDF(format="A4")
    pdf.set_margins(18, 16, 18)
    pdf.set_auto_page_break(True, margin=18)
    pdf.set_title("HospAI - Application Features")
    pdf.add_page()

    def write(text, size, style="", color=(35, 45, 60), before=0.0, after=0.0, indent=0.0, height=5.6):
        if before:
            pdf.ln(before)
        pdf.set_font("helvetica", style, size)
        pdf.set_text_color(*color)
        pdf.set_x(pdf.l_margin + indent)
        pdf.multi_cell(0, height, text, new_x="LMARGIN", new_y="NEXT")
        if after:
            pdf.ln(after)

    def keep_with_next(space):
        if pdf.will_page_break(space):
            pdf.add_page()

    for line in (DOCS / "feature.md").read_text(encoding="utf-8").splitlines():
        line = line.rstrip()
        if not line:
            continue
        if line.startswith("### "):
            keep_with_next(24)
            write(line[4:], 11, "B", before=2, after=0.5)
        elif line.startswith("## "):
            keep_with_next(34)
            write(line[3:], 13.5, "B", NAVY, before=5, height=7)
            pdf.set_draw_color(200, 210, 222)
            pdf.line(pdf.l_margin, pdf.get_y() + 0.5, pdf.w - pdf.r_margin, pdf.get_y() + 0.5)
            pdf.ln(2.5)
        elif line.startswith("# "):
            write(line[2:], 20, "B", NAVY, after=3, height=10)
        elif line.startswith("- "):
            keep_with_next(12)
            y = pdf.get_y()
            pdf.set_font("helvetica", size=10.5)
            pdf.set_text_color(35, 45, 60)
            pdf.set_xy(pdf.l_margin + 2, y)
            pdf.cell(4, 5.6, "\u00b7")
            pdf.set_y(y)
            write(line[2:], 10.5, indent=7)
        else:
            write(line, 10.5, after=1)

    out = DOCS / "feature.pdf"
    pdf.output(str(out))
    return out


if __name__ == "__main__":
    print(build())
