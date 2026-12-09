import { createRoot } from "react-dom/client";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import PrescriptionSheet from "../components/PrescriptionSheet";
import type { PrescriptionSheetOpts } from "../components/PrescriptionSheet";
import type { BrandingConfig } from "./branding";

const SHEET_WIDTH_PX = 794; // A4 width at 96 dpi

/** Renders the HospAI prescription sheet (the doctor's A4 layout) off-screen and returns it as a real A4 PDF. */
export async function prescriptionSheetPdf(opts: PrescriptionSheetOpts, brand: BrandingConfig | null): Promise<Blob> {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${SHEET_WIDTH_PX}px;background:#fff;z-index:-1;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    root.render(<PrescriptionSheet brand={brand} {...opts} extraClass="rx-pdf-capture" />);
    await new Promise((r) => setTimeout(r, 60));
    await (document as any).fonts?.ready;
    await Promise.all(Array.from(host.querySelectorAll("img")).map((img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = () => r(null); }))));
    const sheet = host.firstElementChild as HTMLElement;
    const canvas = await html2canvas(sheet, { scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false, windowWidth: 1200 });
    const pdf = new jsPDF({ orientation: "portrait", unit: "pt", format: "a4", compress: true });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const imgH = (canvas.height * pageW) / canvas.width;
    const img = canvas.toDataURL("image/png", 1.0);
    // A long prescription flows onto further pages instead of being shrunk.
    for (let offset = 0, page = 0; offset < imgH - 1; offset += pageH, page += 1) {
      if (page > 0) pdf.addPage();
      pdf.addImage(img, "PNG", 0, -offset, pageW, imgH, undefined, "FAST");
    }
    const blob = pdf.output("blob");
    if (!blob.size) throw new Error("PDF is empty");
    return blob;
  } finally {
    root.unmount();
    host.remove();
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 10000);
}
