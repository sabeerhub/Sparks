/**
 * components/chat/DocViewer.tsx
 * v1.15.0 — in-app document viewer, mobile and PC.
 *
 * Tapping a document in chat used to open a raw Supabase URL in a
 * new browser tab — a long signed URL in the address bar, which is
 * what Mustapha complained about. Now a document opens here, inside
 * Sparks: full-screen, same black backdrop and 44px-button pattern
 * as the PDF viewer, showing the actual content — never a URL.
 *
 * What each type gets (all lazy-loaded, only when opened):
 *   TXT  — the text itself, readable, scrollable.
 *   CSV  — a real table (first 200 rows), scrollable both ways.
 *   DOCX — converted to readable HTML with mammoth (lazy), then
 *          sanitised before rendering (see below).
 *   XLSX — the first sheet as a real table (first 200 rows), with a
 *          sheet picker when the file has more than one sheet.
 *   DOC  — the old binary Word format cannot be rendered in a
 *          browser honestly, so it gets a clean preview (name, type,
 *          "this older format can't be shown inside Sparks") plus a
 *          real Save button. No fake preview, no URL tab.
 *   ZIP/RAR never reach this viewer — they stay a download row.
 *
 * Safety: the viewer only ever receives the already-signed URL from
 * getMediaUrl() — the storage path is never exposed, nothing is
 * fetched without auth, no new public route. DOCX HTML is run
 * through a small sanitiser (mammoth only emits safe tags from
 * escaped text, but a crafted file must never be able to smuggle a
 * script or a javascript: link in). Saving uses the shared blob
 * download helper — never window.open(url).
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import { X, Download, Loader2, Check, RotateCcw, FileText } from "lucide-react";
import { downloadSignedFile } from "@/components/chat/fileDownload";

type DocKind = "txt" | "csv" | "docx" | "xlsx" | "doc" | "other";

function kindOf(fileName: string): DocKind {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "txt") return "txt";
  if (ext === "csv") return "csv";
  if (ext === "docx") return "docx";
  if (ext === "xlsx") return "xlsx";
  if (ext === "doc") return "doc";
  return "other";
}

const KIND_LABEL: Record<DocKind, string> = {
  txt: "Text document",
  csv: "Spreadsheet (CSV)",
  docx: "Word document",
  xlsx: "Spreadsheet",
  doc: "Word document (.doc)",
  other: "Document",
};

const MAX_TEXT_CHARS = 200_000;
const MAX_ROWS = 200;
const MAX_COLS = 20;

/** Minimal CSV parser: commas, quoted fields, quoted newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  row.push(field);
  rows.push(row);
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

/** Strip anything executable from converted DOCX HTML. Mammoth only
    emits safe tags from escaped text, but a crafted file is never
    trusted to prove that — this is defence in depth. */
function sanitiseDocxHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<(iframe|object|embed|form|input|button|link|meta)[^>]*>/gi, "")
    .replace(/<\/\s*(iframe|object|embed|form|input|button|link|meta)\s*>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/href\s*=\s*("javascript:[^"]*"|'javascript:[^']*')/gi, 'href="#"');
}

interface DocViewerProps {
  /** Already-resolved signed URL for the document. */
  url: string;
  fileName: string;
  senderName: string;
  timestamp: string;
  onClose: () => void;
}

export function DocViewer({ url, fileName, senderName, timestamp, onClose }: DocViewerProps) {
  const [visible, setVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [savedNote, setSavedNote] = useState("");

  const kind = kindOf(fileName);
  const [text, setText] = useState("");
  const [textTruncated, setTextTruncated] = useState(false);
  const [rows, setRows] = useState<string[][]>([]);
  const [rowsTruncated, setRowsTruncated] = useState(false);
  const [docxHtml, setDocxHtml] = useState("");
  const [sheets, setSheets] = useState<string[]>([]);
  const [sheetIndex, setSheetIndex] = useState(0);

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const handleClose = useCallback(() => {
    setVisible(false);
    setTimeout(onClose, 180);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setText("");
    setRows([]);
    setDocxHtml("");
    setSheets([]);
    setSheetIndex(0);

    (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error("fetch failed");
        if (kind === "txt" || kind === "csv") {
          const full = await res.text();
          if (cancelled) return;
          if (kind === "txt") {
            setTextTruncated(full.length > MAX_TEXT_CHARS);
            setText(full.slice(0, MAX_TEXT_CHARS));
          } else {
            const parsed = parseCsv(full);
            setRowsTruncated(parsed.length > MAX_ROWS);
            setRows(parsed.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS)));
          }
        } else if (kind === "docx") {
          const buf = await res.arrayBuffer();
          if (cancelled) return;
          const mammoth = await import("mammoth");
          const result = await mammoth.convertToHtml({ arrayBuffer: buf });
          if (cancelled) return;
          setDocxHtml(sanitiseDocxHtml(result.value));
        } else if (kind === "xlsx") {
          const buf = await res.arrayBuffer();
          if (cancelled) return;
          const XLSX = await import("xlsx");
          const wb = XLSX.read(buf, { type: "array" });
          if (cancelled) return;
          setSheets(wb.SheetNames);
          const first = wb.Sheets[wb.SheetNames[0]!]!;
          const data = XLSX.utils.sheet_to_json<string[]>(first, { header: 1, defval: "" }) as string[][];
          setRowsTruncated(data.length > MAX_ROWS);
          setRows(data.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS)));
        }
        // "doc" and "other" need no fetch beyond the one above — the
        // preview below is honest about what can and cannot be shown.
        if (!cancelled) setLoading(false);
      } catch {
        if (!cancelled) {
          setLoading(false);
          setError("Couldn't open this document.");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [url, kind, reloadKey]);

  // Switching sheets in a spreadsheet re-reads the same fetched
  // workbook — done by re-fetching and picking the sheet, so the
  // code stays simple and the file is never cached in memory.
  const loadSheet = async (index: number) => {
    setSheetIndex(index);
    setLoading(true);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("fetch failed");
      const buf = await res.arrayBuffer();
      const XLSX = await import("xlsx");
      const wb = XLSX.read(buf, { type: "array" });
      const sheet = wb.Sheets[wb.SheetNames[index]!]!;
      const data = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "" }) as string[][];
      setRowsTruncated(data.length > MAX_ROWS);
      setRows(data.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS)));
      setLoading(false);
    } catch {
      setLoading(false);
      setError("Couldn't open this sheet.");
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleClose]);

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    const ok = await downloadSignedFile(url, fileName || "document");
    setDownloading(false);
    if (ok) {
      setSavedNote("Saved");
      setTimeout(() => setSavedNote(""), 2000);
    } else {
      setSavedNote("Couldn't save — try again");
      setTimeout(() => setSavedNote(""), 3000);
    }
  };

  const handleRetry = () => setReloadKey((k) => k + 1);

  return (
    <div
      className="fixed inset-0 z-[200] flex flex-col"
      style={{
        background: "rgba(0,0,0,0.96)",
        opacity: visible ? 1 : 0,
        transition: "opacity 180ms ease-out",
      }}
      role="dialog"
      aria-label={fileName || "Document"}
    >
      {/* Top bar: file name + sender/time, close. */}
      <div className="flex items-center justify-between gap-3 px-4 pt-5 pb-3 relative z-10">
        <div className="text-white min-w-0">
          <div className="text-body font-semibold truncate">{fileName || "Document"}</div>
          <div className="text-caption text-white/60 truncate">
            {senderName} · {timestamp}
          </div>
        </div>
        <button
          onClick={handleClose}
          className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 active:scale-95 transition-transform"
          style={{ background: "rgba(255,255,255,0.15)" }}
          aria-label="Close document viewer"
        >
          <X size={20} color="white" strokeWidth={2} />
        </button>
      </div>

      {/* Centre: the document, on a white page. */}
      <div className="flex-1 overflow-auto relative min-h-0 px-4 pb-4">
        {loading && (
          <div className="flex flex-col items-center justify-center h-full gap-4">
            <div
              className="rounded-[16px] animate-pulse"
              style={{ background: "rgba(255,255,255,0.12)", width: "min(80vw, 420px)", height: "min(60vh, 560px)" }}
            />
            <div className="flex items-center gap-2 text-white/70">
              <Loader2 size={18} className="animate-spin" />
              <span className="text-body">Opening document…</span>
            </div>
          </div>
        )}

        {error && !loading && (
          <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
            <p className="text-white text-body font-semibold">Couldn&apos;t open this document</p>
            <p className="text-white/60 text-body">The file may be damaged, or your connection dropped while loading it.</p>
            <div className="flex items-center gap-3 mt-2">
              <button
                onClick={handleRetry}
                className="min-h-11 px-5 rounded-full flex items-center gap-2 active:scale-95 transition-transform"
                style={{ background: "var(--color-blue)" }}
              >
                <RotateCcw size={18} color="white" strokeWidth={2} />
                <span className="text-white text-body font-semibold">Try again</span>
              </button>
              <button
                onClick={handleDownload}
                disabled={downloading}
                className="min-h-11 px-5 rounded-full flex items-center gap-2 active:scale-95 transition-transform disabled:opacity-50"
                style={{ background: "rgba(255,255,255,0.15)" }}
              >
                <Download size={18} color="white" strokeWidth={2} />
                <span className="text-white text-body font-semibold">{savedNote || "Save"}</span>
              </button>
            </div>
          </div>
        )}

        {!loading && !error && kind === "doc" && (
          <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
            <div
              className="w-16 h-16 rounded-[20px] flex items-center justify-center"
              style={{ background: "rgba(255,255,255,0.12)" }}
            >
              <FileText size={28} color="white" strokeWidth={1.8} />
            </div>
            <p className="text-white text-body font-semibold">{fileName}</p>
            <p className="text-white/60 text-body max-w-sm">
              This is an older Word format (.doc). It can&apos;t be shown inside Sparks, but you can save it and open it in Word.
            </p>
            <button
              onClick={handleDownload}
              disabled={downloading}
              className="min-h-11 px-5 rounded-full flex items-center gap-2 active:scale-95 transition-transform disabled:opacity-50 mt-2"
              style={{ background: "var(--color-blue)" }}
            >
              <Download size={18} color="white" strokeWidth={2} />
              <span className="text-white text-body font-semibold">{savedNote || "Save"}</span>
            </button>
          </div>
        )}

        {!loading && !error && (kind === "txt" || kind === "csv" || kind === "docx" || kind === "xlsx") && (
          <div
            className="rounded-[16px] mx-auto px-5 py-5 md:px-8 md:py-6"
            style={{ background: "white", maxWidth: 720, minHeight: "60vh" }}
          >
            {kind === "txt" && (
              <>
                <pre
                  className="text-body whitespace-pre-wrap break-words"
                  style={{ color: "var(--color-black)", fontFamily: "inherit" }}
                >
                  {text || "This text file is empty."}
                </pre>
                {textTruncated && (
                  <p className="text-caption mt-4" style={{ color: "var(--color-gray-1)" }}>
                    Showing the first part of a long file — save it to read the rest.
                  </p>
                )}
              </>
            )}

            {(kind === "csv" || kind === "xlsx") && (
              <>
                {sheets.length > 1 && (
                  <div className="flex gap-2 overflow-x-auto pb-3 mb-1">
                    {sheets.map((name, i) => (
                      <button
                        key={name}
                        onClick={() => loadSheet(i)}
                        aria-pressed={sheetIndex === i}
                        className="min-h-11 px-4 rounded-full text-body font-semibold whitespace-nowrap flex-shrink-0"
                        style={
                          sheetIndex === i
                            ? { background: "var(--color-blue)", color: "#fff" }
                            : { background: "var(--color-gray-3)", color: "var(--color-black)" }
                        }
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                )}
                {rows.length === 0 ? (
                  <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                    This spreadsheet is empty.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="border-collapse w-full text-body" style={{ color: "var(--color-black)" }}>
                      <tbody>
                        {rows.map((row, ri) => (
                          <tr key={ri} style={ri === 0 ? { fontWeight: 600 } : undefined}>
                            {row.map((cell, ci) => (
                              <td
                                key={ci}
                                className="px-3 py-2 align-top whitespace-nowrap"
                                style={{ borderBottom: "1px solid var(--color-gray-2)" }}
                              >
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {rowsTruncated && (
                  <p className="text-caption mt-4" style={{ color: "var(--color-gray-1)" }}>
                    Showing the first {MAX_ROWS} rows — save it to see the rest.
                  </p>
                )}
              </>
            )}

            {kind === "docx" && (
              <div
                className="docx-content text-body leading-relaxed"
                style={{ color: "var(--color-black)", wordBreak: "break-word" }}
                // Sanitised in sanitiseDocxHtml above — mammoth only
                // emits safe tags from escaped text, and scripts,
                // styles, frames and javascript: links are stripped.
                dangerouslySetInnerHTML={{ __html: docxHtml || "<p>This Word document is empty.</p>" }}
              />
            )}
          </div>
        )}
      </div>

      {/* Bottom bar: what it is, and Save. */}
      {!loading && !error && (
        <div className="px-4 pb-7 pt-3 relative z-10">
          <div className="flex items-center justify-center gap-6">
            <span className="text-white/80 text-body">{KIND_LABEL[kind]}</span>
            <button
              onClick={handleDownload}
              disabled={downloading}
              aria-label="Download document"
              className="flex flex-col items-center gap-1 active:scale-95 transition-transform disabled:opacity-50 min-w-11"
            >
              {savedNote && savedNote !== "Couldn't save — try again" ? (
                <Check size={22} color="white" strokeWidth={2} />
              ) : (
                <Download size={22} color="white" strokeWidth={2} />
              )}
              <span className="text-caption text-white/80">{savedNote || "Save"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
