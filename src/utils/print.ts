import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import { marked } from "marked";
import { sanitizeMarkdownHtml } from "./previewSecurity";

// ============================================================================
// Kunai — Fast Native Print Engine (Page-Range PDF Blob Print + Docs)
// ============================================================================

const PRINT_ROOT_ID = "kunai-print-root";

function getOrCreatePrintRoot(mode: "pdf" | "doc"): HTMLDivElement {
  const existing = document.getElementById(PRINT_ROOT_ID);
  if (existing) existing.remove();

  const root = document.createElement("div");
  root.id = PRINT_ROOT_ID;
  root.setAttribute("data-print-mode", mode);
  document.body.appendChild(root);
  return root;
}

function schedulePrintAndCleanup(
  root: HTMLElement,
  objectUrls: string[] = []
): Promise<void> {
  return new Promise((resolve) => {
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.removeEventListener("afterprint", cleanup);
      root.remove();
      for (const u of objectUrls) {
        URL.revokeObjectURL(u);
      }
      resolve();
    };

    window.addEventListener("afterprint", cleanup);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.print();
        window.setTimeout(cleanup, 1500);
      });
    });
  });
}

function canvasToBlobUrl(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Failed to encode PDF page for print."));
          return;
        }
        resolve(URL.createObjectURL(blob));
      },
      "image/jpeg",
      0.92
    );
  });
}

/**
 * Parses a human page range like "1-5, 8, 12-15" into a sorted, deduplicated
 * array of valid 1-based page numbers within [1, maxPages].
 */
export function parsePageRange(input: string, maxPages: number): number[] {
  const clean = input.trim();
  if (!clean || maxPages <= 0) return [];

  const result = new Set<number>();
  for (const part of clean.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const dashIdx = token.indexOf("-");
    if (dashIdx !== -1) {
      const a = parseInt(token.slice(0, dashIdx).trim(), 10);
      const b = parseInt(token.slice(dashIdx + 1).trim(), 10);
      if (Number.isNaN(a) || Number.isNaN(b)) continue;
      const start = Math.max(1, Math.min(a, b));
      const end = Math.min(maxPages, Math.max(a, b));
      for (let p = start; p <= end; p++) result.add(p);
    } else {
      const p = parseInt(token, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= maxPages) {
        result.add(p);
      }
    }
  }
  return Array.from(result).sort((a, b) => a - b);
}

/**
 * Prints ONLY the specified PDF pages using lightweight JPEG Blob URLs,
 * immediate canvas & PDF.js page cleanup, and full AbortSignal cancellation.
 */
export async function printPdfPages(
  pdfDoc: PDFDocumentProxy,
  pageNumbers: number[],
  rotation = 0,
  opts?: {
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  }
): Promise<boolean> {
  if (pageNumbers.length === 0) return false;

  const root = getOrCreatePrintRoot("pdf");
  const objectUrls: string[] = [];
  const total = pageNumbers.length;
  const printScale = total > 25 ? 1.5 : 1.85;

  const abortCleanup = () => {
    root.remove();
    for (const u of objectUrls) URL.revokeObjectURL(u);
  };

  try {
    for (let i = 0; i < total; i++) {
      if (opts?.signal?.aborted) {
        abortCleanup();
        return false;
      }

      const pageNum = pageNumbers[i];
      opts?.onProgress?.(i + 1, total);

      const page = await pdfDoc.getPage(pageNum);
      if (opts?.signal?.aborted) {
        page.cleanup();
        abortCleanup();
        return false;
      }

      const viewport = page.getViewport({ scale: printScale, rotation });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));

      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) {
        page.cleanup();
        continue;
      }

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        canvas,
        viewport,
      }).promise;

      const blobUrl = await canvasToBlobUrl(canvas);
      objectUrls.push(blobUrl);

      // Immediately release canvas GPU/RAM & PDF.js page resources
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();

      const pageWrap = document.createElement("div");
      pageWrap.className = "kunai-print-pdf-page";
      const img = document.createElement("img");
      img.src = blobUrl;
      img.alt = `Page ${pageNum}`;
      pageWrap.appendChild(img);
      root.appendChild(pageWrap);

      // Yield briefly every 2 pages so UI & Cancel button stay responsive
      if (i % 2 === 1) {
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }
    }

    if (opts?.signal?.aborted) {
      abortCleanup();
      return false;
    }

    await schedulePrintAndCleanup(root, objectUrls);
    return true;
  } catch (err) {
    abortCleanup();
    throw err;
  }
}

/**
 * Prints sanitized Markdown onto a clean white paper layout.
 */
export async function printMarkdownDocument(title: string, markdown: string): Promise<void> {
  const root = getOrCreatePrintRoot("doc");

  const header = document.createElement("div");
  header.className = "kunai-print-doc-header";
  header.textContent = title;
  root.appendChild(header);

  const body = document.createElement("article");
  body.className = "kunai-print-md-body";
  const rawHtml = marked.parse(markdown, { async: false, gfm: true, breaks: false }) as string;
  body.innerHTML = sanitizeMarkdownHtml(rawHtml);
  root.appendChild(body);

  await schedulePrintAndCleanup(root);
}

/**
 * Prints plain text, code, or formatted structured data cleanly on white paper.
 */
export async function printTextDocument(title: string, content: string): Promise<void> {
  const root = getOrCreatePrintRoot("doc");

  const header = document.createElement("div");
  header.className = "kunai-print-doc-header";
  header.textContent = title;
  root.appendChild(header);

  const pre = document.createElement("pre");
  pre.className = "kunai-print-code-body";
  pre.textContent = content;
  root.appendChild(pre);

  await schedulePrintAndCleanup(root);
}
