import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { FiEye, FiFileText, FiImage, FiType, FiUpload } from "react-icons/fi";
import { Button, Input, Textarea } from "../components/ui";
import { API_BASE } from "../lib/constants";
import { apiFetch, getHospitalCode } from "../lib/api";
import { applyBranding, fitMm, loadBranding, type BrandingConfig } from "../lib/branding";
import type { Notice } from "../types";

type Props = { setNotice: Dispatch<SetStateAction<Notice | null>> };
type Alignment = "left" | "center" | "right";

const PX_PER_MM = 3; // preview scale: 180mm content width -> 540px
const ACCEPT = ".png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml";

export default function BrandingPage({ setNotice }: Props) {
  const [cfg, setCfg] = useState<BrandingConfig | null>(null);
  const [title, setTitle] = useState("");
  const [titleFontSize, setTitleFontSize] = useState("");
  const [footerText, setFooterText] = useState("");
  const [alignment, setAlignment] = useState<Alignment>("left");
  const [titleAlign, setTitleAlign] = useState<Alignment>("center");
  const [titleOffX, setTitleOffX] = useState("0");
  const [titleOffY, setTitleOffY] = useState("0");
  const [offsetX, setOffsetX] = useState("0");
  const [offsetY, setOffsetY] = useState("0");
  const [autoFit, setAutoFit] = useState(true);
  const [busy, setBusy] = useState<string>("");
  const [dragging, setDragging] = useState<"logo" | "footer" | "">("");
  const [error, setError] = useState("");
  const logoInput = useRef<HTMLInputElement>(null);
  const footerInput = useRef<HTMLInputElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [previewScale, setPreviewScale] = useState(1);
  const [previewHeight, setPreviewHeight] = useState<number | null>(null);

  useEffect(() => {
    const sheet = sheetRef.current;
    const inner = innerRef.current;
    if (!sheet || !inner) return;
    const update = () => {
      const style = window.getComputedStyle(sheet);
      const avail = sheet.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0");
      const contentW = 180 * PX_PER_MM;
      const nextScale = avail > 0 ? Math.min(1, avail / contentW) : 1;
      setPreviewScale(nextScale);
      setPreviewHeight(inner.offsetHeight * nextScale);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(sheet);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [cfg]);

  const hydrate = useCallback((data: BrandingConfig) => {
    setCfg(data);
    setTitle(data.hospital_title || "");
    setTitleFontSize(data.title_font_size_pt != null ? String(data.title_font_size_pt) : "");
    setFooterText(data.footer_text || "");
    setAlignment(data.logo_alignment || "left");
    setTitleAlign(data.title_alignment || "center");
    setTitleOffX(String(data.title_offset_x_mm ?? 0));
    setTitleOffY(String(data.title_offset_y_mm ?? 0));
    setOffsetX(String(data.logo_offset_x_mm ?? 0));
    setOffsetY(String(data.logo_offset_y_mm ?? 0));
    setAutoFit(data.auto_fit_scaling !== false);
  }, []);

  // The settings view omits inline image data; the preview fetches the assets via their URLs.
  const refreshGlobal = useCallback(async () => { await loadBranding(); }, []);

  useEffect(() => {
    apiFetch<BrandingConfig>("/api/branding").then(hydrate).catch((e) => setError(e?.message || "Unable to load branding settings."));
  }, [hydrate]);

  const baseUrl = (API_BASE || "").replace(/\/+$/, "").replace(/\/api$/, "");

  const upload = async (kind: "logo" | "footer", file: File | undefined | null) => {
    if (!file) return;
    setBusy(kind);
    setError("");
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(`${baseUrl}/api/branding/${kind}`, { method: "POST", body, credentials: "include", headers: { "X-Hospital-Code": getHospitalCode() } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data?.detail === "string" ? data.detail : data?.error || "Upload failed.");
      setCfg(data);
      await refreshGlobal();
      setNotice({ type: "success", message: kind === "logo" ? "Logo uploaded and auto-fitted." : "Footer image uploaded and auto-fitted." });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const removeAsset = async (kind: "logo" | "footer") => {
    setBusy(kind);
    setError("");
    try {
      setCfg(await apiFetch<BrandingConfig>(`/api/branding/${kind}`, { method: "DELETE" }));
      await refreshGlobal();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const save = async () => {
    setBusy("save");
    setError("");
    try {
      const customPt = titleFontSize.trim() ? Number(titleFontSize) : null;
      const data = await apiFetch<BrandingConfig>("/api/branding", {
        method: "PUT",
        body: JSON.stringify({
          hospital_title: title,
          title_font_size_pt: customPt != null && !isNaN(customPt) ? customPt : null,
          footer_text: footerText,
          logo_alignment: alignment,
          title_alignment: titleAlign,
          title_offset_x_mm: Number(titleOffX) || 0,
          title_offset_y_mm: Number(titleOffY) || 0,
          logo_offset_x_mm: Number(offsetX) || 0,
          logo_offset_y_mm: Number(offsetY) || 0,
          auto_fit_scaling: autoFit,
        }),
      });
      hydrate(data);
      await refreshGlobal();
      setNotice({ type: "success", message: "Branding saved. New prints and PDFs use it immediately." });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const resetAll = async () => {
    if (!window.confirm("Remove all custom branding and go back to the default HospAI documents?")) return;
    setBusy("reset");
    setError("");
    try {
      await apiFetch("/api/branding/logo", { method: "DELETE" });
      await apiFetch("/api/branding/footer", { method: "DELETE" });
      const data = await apiFetch<BrandingConfig>("/api/branding", {
        method: "PUT",
        body: JSON.stringify({ hospital_title: "", title_font_size_pt: null, footer_text: "", logo_alignment: "left", title_alignment: "center", title_offset_x_mm: 0, title_offset_y_mm: 0, logo_offset_x_mm: 0, logo_offset_y_mm: 0, auto_fit_scaling: true }),
      });
      hydrate(data);
      applyBranding(null);
      await refreshGlobal();
      setNotice({ type: "success", message: "Branding reset to HospAI defaults." });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const onDrop = (kind: "logo" | "footer") => (e: React.DragEvent) => {
    e.preventDefault();
    setDragging("");
    void upload(kind, e.dataTransfer.files?.[0]);
  };

  // ---- live preview (A4 content width, header + footer) ----
  const ox = Number(offsetX) || 0;
  const oy = Number(offsetY) || 0;
  const logoBox = cfg?.logo_box_mm || [70, 28];
  const footerBox = cfg?.footer_box_mm || [150, 9];
  const logoSrc = cfg?.logo ? `${baseUrl}${cfg.logo.url}` : "";
  const footerSrc = cfg?.footer ? `${baseUrl}${cfg.footer.url}` : "";
  const [lw, lh] = fitMm(cfg?.logo?.width_px ?? null, cfg?.logo?.height_px ?? null, logoBox[0], logoBox[1], autoFit);
  const [fw, fh] = fitMm(cfg?.footer?.width_px ?? null, cfg?.footer?.height_px ?? null, footerBox[0], footerBox[1], true);
  const trimmedTitle = title.trim();
  const titleLines = trimmedTitle.replace(/\\n/g, "\n").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const maxLineLen = titleLines.length ? Math.max(...titleLines.map((l) => l.length)) : 0;
  const customPt = titleFontSize.trim() ? Number(titleFontSize) : null;
  const titleFontSizePt = (customPt && !isNaN(customPt) && customPt >= 6 && customPt <= 36)
    ? customPt
    : (maxLineLen <= 20 ? 18 : maxLineLen <= 32 ? 15.5 : maxLineLen <= 48 ? 13.5 : maxLineLen <= 65 ? 11.5 : 10);
  const titleEl = titleLines.length ? (
    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: titleAlign === "left" ? "flex-start" : titleAlign === "right" ? "flex-end" : "center", justifyContent: "center", gap: 2, textAlign: titleAlign, position: "relative", left: (Number(titleOffX) || 0) * PX_PER_MM, top: (Number(titleOffY) || 0) * PX_PER_MM }}>
      {titleLines.map((line, idx) => (
        <div
          key={idx}
          style={{
            font: `${idx === 0 ? 800 : 600} ${idx === 0 ? titleFontSizePt : Math.max(titleFontSizePt - 3, 9.5)}pt Arial, sans-serif`,
            color: idx === 0 ? "#000" : "#334155",
            textTransform: "uppercase",
            lineHeight: 1.25,
            letterSpacing: "-0.2px",
            wordBreak: "break-word",
          }}
        >
          {line}
        </div>
      ))}
    </div>
  ) : null;
  const logoEl = cfg?.logo ? (
    <img src={logoSrc} alt="Logo preview" style={{ width: lw * PX_PER_MM, height: lh * PX_PER_MM, objectFit: "contain", position: "relative", left: ox * PX_PER_MM, top: oy * PX_PER_MM, display: "block" }} />
  ) : null;

  if (!cfg) {
    return <div className="panel"><p className="muted">{error || "Loading branding settings…"}</p></div>;
  }

  return (
    <div className="branding-layout">
      <div style={{ minWidth: 0 }}>
        {error && <div role="alert" className="branding-card branding-error">{error}</div>}

        <section className="branding-card">
          <div className="branding-card-hd">
            <span className="branding-card-icon"><FiType size={16} /></span>
            <h3>Hospital title</h3>
          </div>
          <label className="muted" htmlFor="branding-title" style={{ fontSize: 12, display: "block", marginBottom: 6 }}>
            Printed on documents in place of “HospAI”. Press Shift+Enter or Enter to add a new line.
          </label>
          <Textarea
            id="branding-title"
            rows={2}
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.shiftKey) {
                e.stopPropagation();
              }
            }}
            placeholder="e.g. Sunrise Multispeciality Hospital"
            style={{ resize: "vertical", minHeight: 64, fontFamily: "inherit" }}
          />

          <div style={{ marginTop: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "6px", marginBottom: 6 }}>
              <label htmlFor="branding-font-size" className="muted" style={{ fontSize: 12, fontWeight: 600 }}>
                Font size (pt)
              </label>
              <span className="muted" style={{ fontSize: 11 }}>
                {titleFontSize.trim() ? `${titleFontSize} pt (custom)` : "Auto (scales dynamically)"}
              </span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ width: 100 }}>
                <Input
                  id="branding-font-size"
                  type="number"
                  min={8}
                  max={36}
                  step={0.5}
                  value={titleFontSize}
                  onChange={(e) => setTitleFontSize(e.target.value)}
                  placeholder="Auto"
                />
              </div>
              <div className="branding-chip-group" role="group" aria-label="Font size presets">
                <Button
                  type="button"
                  size="sm"
                  variant={!titleFontSize.trim() ? "primary" : "secondary"}
                  onClick={() => setTitleFontSize("")}
                >
                  Auto
                </Button>
                {[10, 11, 12, 13.5, 15, 16.5, 18, 20].map((pt) => (
                  <Button
                    key={pt}
                    type="button"
                    size="sm"
                    variant={titleFontSize.trim() === String(pt) ? "primary" : "secondary"}
                    onClick={() => setTitleFontSize(String(pt))}
                  >
                    {pt} pt
                  </Button>
                ))}
              </div>
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="muted" style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Title position</div>
            <div className="branding-seg" role="group" aria-label="Title alignment">
              {(["left", "center", "right"] as Alignment[]).map((a) => (
                <Button key={a} variant={titleAlign === a ? "primary" : "secondary"} size="sm" aria-pressed={titleAlign === a} onClick={() => setTitleAlign(a)}>
                  {a[0].toUpperCase() + a.slice(1)}
                </Button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <label htmlFor="branding-title-offset-x" className="muted" style={{ fontSize: 12, fontWeight: 500, whiteSpace: "nowrap" }}>X offset (mm)</label>
                <div style={{ width: 90 }}>
                  <Input id="branding-title-offset-x" type="number" min={-30} max={30} step={0.5} data-allow-wheel="true" value={titleOffX} onChange={(e) => setTitleOffX(e.target.value)} />
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <label htmlFor="branding-title-offset-y" className="muted" style={{ fontSize: 12, fontWeight: 500, whiteSpace: "nowrap" }}>Y offset (mm)</label>
                <div style={{ width: 90 }}>
                  <Input id="branding-title-offset-y" type="number" min={-30} max={30} step={0.5} data-allow-wheel="true" value={titleOffY} onChange={(e) => setTitleOffY(e.target.value)} />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="branding-card">
          <div className="branding-card-hd">
            <span className="branding-card-icon"><FiImage size={16} /></span>
            <h3>Header logo</h3>
          </div>
          <div
            className={`branding-dropzone ${dragging === "logo" ? "is-dragging" : ""}`}
            onClick={() => logoInput.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragging("logo"); }}
            onDragLeave={() => setDragging("")}
            onDrop={onDrop("logo")}
            role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") logoInput.current?.click(); }}
          >
            <FiUpload size={20} className="branding-dropzone-icon" />
            <div>{busy === "logo" ? "Uploading…" : cfg.logo ? "Drop or click to replace the logo" : "Drop a logo here or click to browse"}</div>
            <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>PNG, JPG or SVG · up to 5 MB · automatically scaled to fit the header</div>
          </div>
          <input ref={logoInput} type="file" accept={ACCEPT} hidden onChange={(e) => { void upload("logo", e.target.files?.[0]); e.target.value = ""; }} />
          {cfg.logo && <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => removeAsset("logo")} style={{ marginTop: 8 }}>Remove logo</Button>}

          <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <div className="muted" style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Position</div>
              <div className="branding-seg" role="group" aria-label="Logo alignment">
                {(["left", "center", "right"] as Alignment[]).map((a) => (
                  <Button key={a} variant={alignment === a ? "primary" : "secondary"} size="sm" aria-pressed={alignment === a} onClick={() => setAlignment(a)}>
                    Top-{a[0].toUpperCase() + a.slice(1)}
                  </Button>
                ))}
              </div>
            </div>

            <div>
              <div className="muted" style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Position fine-tuning</div>
              <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <label htmlFor="branding-offset-x" className="muted" style={{ fontSize: 12, fontWeight: 500, whiteSpace: "nowrap" }}>
                    X offset (mm)
                  </label>
                  <div style={{ width: 90 }}>
                    <Input id="branding-offset-x" type="number" min={-30} max={30} step={0.5} data-allow-wheel="true" value={offsetX} onChange={(e) => setOffsetX(e.target.value)} />
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <label htmlFor="branding-offset-y" className="muted" style={{ fontSize: 12, fontWeight: 500, whiteSpace: "nowrap" }}>
                    Y offset (mm)
                  </label>
                  <div style={{ width: 90 }}>
                    <Input id="branding-offset-y" type="number" min={-30} max={30} step={0.5} data-allow-wheel="true" value={offsetY} onChange={(e) => setOffsetY(e.target.value)} />
                  </div>
                </div>
              </div>
            </div>

            <div>
              <label style={{ display: "inline-flex", gap: 8, alignItems: "center", fontSize: 12.5, color: "#334155", cursor: "pointer", userSelect: "none" }}>
                <input type="checkbox" checked={autoFit} onChange={(e) => setAutoFit(e.target.checked)} style={{ width: 16, height: 16, cursor: "pointer" }} />
                <span>Auto-fit scaling (resize into the header box, aspect ratio preserved)</span>
              </label>
            </div>
          </div>
        </section>

        <section className="branding-card">
          <div className="branding-card-hd">
            <span className="branding-card-icon"><FiFileText size={16} /></span>
            <h3>Footer</h3>
          </div>
          <div
            className={`branding-dropzone ${dragging === "footer" ? "is-dragging" : ""}`}
            onClick={() => footerInput.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragging("footer"); }}
            onDragLeave={() => setDragging("")}
            onDrop={onDrop("footer")}
            role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") footerInput.current?.click(); }}
          >
            <FiUpload size={20} className="branding-dropzone-icon" />
            <div>{busy === "footer" ? "Uploading…" : cfg.footer ? "Drop or click to replace the footer image" : "Optional footer image (PNG, JPG or SVG)"}</div>
          </div>
          <input ref={footerInput} type="file" accept={ACCEPT} hidden onChange={(e) => { void upload("footer", e.target.files?.[0]); e.target.value = ""; }} />
          {cfg.footer && <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => removeAsset("footer")} style={{ marginTop: 8 }}>Remove footer image</Button>}
          <label htmlFor="branding-footer-text" className="muted" style={{ fontSize: 12, fontWeight: 600, display: "block", marginTop: 14, marginBottom: 6 }}>Footer / disclaimer text</label>
          <Textarea id="branding-footer-text" rows={3} maxLength={500} value={footerText} onChange={(e) => setFooterText(e.target.value)} placeholder="Leave blank for “Thank you for choosing …”" />
        </section>

        <div className="branding-actions">
          <Button variant="primary" disabled={!!busy} onClick={save}>{busy === "save" ? "Saving…" : "Save branding"}</Button>
          <Button variant="secondary" disabled={!!busy} onClick={resetAll}>Reset to defaults</Button>
        </div>
      </div>

      <div className="branding-preview-col">
        <section className="branding-card">
          <div className="branding-card-hd branding-card-hd-between">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span className="branding-card-icon"><FiEye size={16} /></span>
              <h3>Live preview</h3>
            </div>
            <span className="branding-preview-tag">A4 Print</span>
          </div>
          <div className="branding-preview-sheet" ref={sheetRef}>
            <div style={{ width: "100%", height: previewHeight ?? "auto", overflow: "hidden" }}>
              <div
                ref={innerRef}
                style={{
                  width: 180 * PX_PER_MM,
                  transform: `scale(${previewScale})`,
                  transformOrigin: "top left",
                }}
              >
              <div style={{
                minHeight: Math.max(28 * PX_PER_MM, (lh + 10) * PX_PER_MM),
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                borderBottom: "2px solid #000",
                paddingBottom: 8,
                paddingTop: 8,
                boxSizing: "border-box",
                width: "100%",
                overflow: "visible",
              }}>
                {logoEl ? (
                  !trimmedTitle ? (
                    <div style={{ width: "100%", display: "flex", justifyContent: alignment === "center" ? "center" : alignment === "right" ? "flex-end" : "flex-start" }}>
                      {logoEl}
                    </div>
                  ) : alignment === "center" ? (
                    <div style={{ width: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6 }}>
                      <div>{logoEl}</div>
                      {titleEl}
                      {titleAlign === "center" && <div style={{ width: lw * PX_PER_MM, flexShrink: 0 }} aria-hidden="true" />}
                    </div>
                  ) : alignment === "right" ? (
                    <div style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      {titleAlign === "center" && <div style={{ width: lw * PX_PER_MM, flexShrink: 0 }} aria-hidden="true" />}
                      {titleEl}
                      <div style={{ width: lw * PX_PER_MM, flexShrink: 0, display: "flex", justifyContent: "flex-end" }}>{logoEl}</div>
                    </div>
                  ) : (
                    <div style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div style={{ width: lw * PX_PER_MM, flexShrink: 0, display: "flex", justifyContent: "flex-start" }}>{logoEl}</div>
                      {titleEl}
                    </div>
                  )
                ) : trimmedTitle ? (
                  titleEl
                ) : (
                  <div className="muted" style={{ fontSize: 12, textAlign: "center", width: "100%" }}>Default HospAI header (no custom logo or title)</div>
                )}
              </div>
              <div style={{ margin: "14px 0 90px", color: "#94a3b8", fontSize: 11 }}>Document title · patient details · body…</div>
              <div style={{ position: "relative", marginTop: 14 }}>
                <div style={{ display: "flex", alignItems: "center", width: "100%", marginBottom: 6 }}>
                  <div style={{ flex: 1, borderTop: "1.5px solid #000" }} />
                  {(footerSrc || logoSrc) && (
                    <img
                      src={footerSrc || logoSrc}
                      alt="Footer badge preview"
                      style={{
                        height: 20,
                        width: 20,
                        objectFit: "contain",
                        margin: "0 6px",
                        borderRadius: "50%",
                        display: "block",
                      }}
                    />
                  )}
                  <div style={{ flex: 1, borderTop: "1.5px solid #000" }} />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", font: "italic 7.5pt Arial, sans-serif" }}>
                  <span>{footerText.trim() || `Thank you for choosing ${title.trim().replace(/[\r\n]+/g, ", ") || "HospAI"}.`}</span>
                  <span>Page 1 of 1</span>
                </div>
              </div>
              </div>
            </div>
          </div>
          <p className="muted" style={{ fontSize: 11, margin: "8px 0 0" }}>Applies to prescriptions, pharmacy bills, discharge summaries, OP/IP prints and exported PDFs. Documents fall back to the default HospAI layout wherever nothing is configured.</p>
        </section>
      </div>
    </div>
  );
}
