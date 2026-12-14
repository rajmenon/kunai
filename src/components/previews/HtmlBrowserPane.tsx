import React, { useMemo, useState } from "react";
import {
  Globe,
  ShieldCheck,
  Monitor,
  Tablet,
  Smartphone,
  Maximize2,
  RotateCw,
  ExternalLink,
  X,
  Printer,
} from "lucide-react";
import { sanitizeHtmlForSandboxPreview } from "../../utils/previewSecurity";

export interface HtmlBrowserPaneProps {
  title: string;
  htmlContent: string;
  isHtmlFile: boolean;
  isTauri: boolean;
  onOpenExternalMiniBrowser: (url: string) => void;
  onPrintHtml?: () => void;
  onClose: () => void;
}

type ViewportPreset = "full" | "desktop" | "tablet" | "mobile";

const VIEWPORT_WIDTHS: Record<ViewportPreset, string> = {
  full: "100%",
  desktop: "1280px",
  tablet: "768px",
  mobile: "390px",
};

export const HtmlBrowserPane: React.FC<HtmlBrowserPaneProps> = ({
  title,
  htmlContent,
  isHtmlFile,
  isTauri,
  onOpenExternalMiniBrowser,
  onPrintHtml,
  onClose,
}) => {
  const [viewport, setViewport] = useState<ViewportPreset>("full");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [urlInput, setUrlInput] = useState("http://localhost:3000");

  const sanitizedSrcDoc = useMemo(() => {
    const fallbackHtml = `<!doctype html>
<html>
<head>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; padding: 28px; color: #1e293b; background: #f8fafc; }
  .card { max-width: 520px; margin: 24px auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 20px 24px; }
  h2 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0; font-size: 13.5px; color: #475569; line-height: 1.55; }
  code { background: #f1f5f9; padding: 1px 5px; border-radius: 4px; font-size: 12.5px; }
</style>
</head>
<body>
  <div class="card">
    <h2>Kunai Sandboxed HTML Preview</h2>
    <p>Open or create any <code>.html</code> / <code>.htm</code> file to preview its live HTML &amp; CSS layout here with scripts strictly disabled, or enter an <code>http://</code> / <code>https://</code> URL above to launch Kunai's isolated zero-bloat WebView2 mini browser.</p>
  </div>
</body>
</html>`;
    return sanitizeHtmlForSandboxPreview(isHtmlFile ? htmlContent : fallbackHtml);
  }, [htmlContent, isHtmlFile]);

  const handleOpenUrl = (e: React.FormEvent) => {
    e.preventDefault();
    let target = urlInput.trim();
    if (!target) return;
    if (!/^https?:\/\//i.test(target)) {
      target = `https://${target}`;
      setUrlInput(target);
    }
    onOpenExternalMiniBrowser(target);
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        minHeight: 0,
        background: "var(--bg-primary)",
        color: "var(--text-primary)",
        fontFamily: "var(--font-sans)",
      }}
    >
      {/* Top Bar: HTML Preview Status + Viewport Switcher + Print + Close */}
      <div
        style={{
          height: 36,
          minHeight: 36,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "0 10px",
          background: "var(--bg-secondary)",
          borderBottom: "1px solid var(--border)",
          fontSize: 12,
          userSelect: "none",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
          <Globe size={13} style={{ color: "var(--accent)", flexShrink: 0 }} />
          <span
            style={{
              fontWeight: 600,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            HTML Preview
          </span>
          <span
            style={{
              fontSize: 11,
              color: "var(--text-muted)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {isHtmlFile ? title : "No .html file active"}
          </span>
          <span
            title="Rendered inside a strict <iframe sandbox=''> with empty permissions and pre-stripped <script> tags. JavaScript, forms, popups, and IPC are completely disabled."
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "1px 6px",
              borderRadius: 4,
              background: "rgba(34, 197, 94, 0.12)",
              color: "var(--success)",
              fontSize: 10,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            <ShieldCheck size={11} />
            <span>Sandboxed • No JS</span>
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
          <button
            type="button"
            className={`kunai-pdf-btn ${viewport === "full" ? "active" : ""}`}
            onClick={() => setViewport("full")}
            title="Full Width"
          >
            <Maximize2 size={12} />
          </button>
          <button
            type="button"
            className={`kunai-pdf-btn ${viewport === "desktop" ? "active" : ""}`}
            onClick={() => setViewport("desktop")}
            title="Desktop (1280px)"
          >
            <Monitor size={12} />
          </button>
          <button
            type="button"
            className={`kunai-pdf-btn ${viewport === "tablet" ? "active" : ""}`}
            onClick={() => setViewport("tablet")}
            title="Tablet (768px)"
          >
            <Tablet size={12} />
          </button>
          <button
            type="button"
            className={`kunai-pdf-btn ${viewport === "mobile" ? "active" : ""}`}
            onClick={() => setViewport("mobile")}
            title="Mobile (390px)"
          >
            <Smartphone size={12} />
          </button>

          <div className="kunai-pdf-divider" />

          <button
            type="button"
            className="kunai-pdf-btn"
            onClick={() => setReloadNonce((n) => n + 1)}
            title="Reload Preview"
          >
            <RotateCw size={12} />
          </button>
          {onPrintHtml && (
            <button
              type="button"
              className="kunai-pdf-btn"
              onClick={onPrintHtml}
              title="Print Document"
            >
              <Printer size={12} />
            </button>
          )}
          <button
            type="button"
            className="kunai-pdf-btn"
            onClick={onClose}
            title="Close HTML Browser Pane"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Zero-Bloat Mini Browser URL Bar (opens isolated WebView2 window with zero Tauri IPC) */}
      <form
        onSubmit={handleOpenUrl}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "5px 10px",
          background: "var(--bg-tertiary)",
          borderBottom: "1px solid var(--border)",
          fontSize: 11.5,
        }}
      >
        <input
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder="http://localhost:3000 or https://..."
          aria-label="Mini browser URL"
          style={{
            flex: 1,
            height: 24,
            padding: "0 8px",
            borderRadius: 5,
            border: "1px solid var(--border)",
            background: "var(--bg-primary)",
            color: "var(--text-primary)",
            fontFamily: "var(--font-mono)",
            fontSize: 11.5,
          }}
        />
        <button
          type="submit"
          className="kunai-pdf-btn active"
          title={
            isTauri
              ? "Open URL in isolated WebView2 Mini Browser window (zero Tauri IPC)"
              : "Open URL in new browser tab"
          }
        >
          <ExternalLink size={12} />
          <span>{isTauri ? "Open Mini Browser" : "Open Tab"}</span>
        </button>
      </form>

      {/* Sandboxed HTML Render Stage (strict empty sandbox="" blocks ALL script execution) */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "auto",
          display: "flex",
          justifyContent: "center",
          padding: viewport === "full" ? 0 : 16,
          background: "var(--bg-tertiary)",
        }}
      >
        <iframe
          key={reloadNonce}
          title={`Sandboxed HTML Preview — ${title}`}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={sanitizedSrcDoc}
          style={{
            width: VIEWPORT_WIDTHS[viewport],
            maxWidth: "100%",
            height: "100%",
            border: viewport === "full" ? "none" : "1px solid var(--border-strong)",
            borderRadius: viewport === "full" ? 0 : 8,
            background: "#ffffff",
            boxShadow: viewport === "full" ? "none" : "var(--shadow-lg)",
          }}
        />
      </div>
    </div>
  );
};
