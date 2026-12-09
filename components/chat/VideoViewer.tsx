/**
 * components/chat/VideoViewer.tsx
 * v1.15.0 — in-app video viewer, mobile and PC.
 *
 * Before 0059 a video could not be sent at all: the composer only
 * offered Photo and Document, an MP4 was misread as a voice note and
 * a MOV was refused. Now a video opens here, inside Sparks: a
 * full-screen black viewer with the phone's own video player
 * (play/pause, seek, volume, fullscreen) — never a raw Supabase
 * URL in a tab, never a download-only row.
 *
 * Safety: the viewer only ever receives the already-signed URL from
 * getMediaUrl() — the storage path is never exposed, nothing is
 * fetched without auth, no new public route. Saving uses the shared
 * blob download helper — never window.open(url).
 */
"use client";

import { useState, useEffect, useCallback } from "react";
import { X, Download, Loader2, Check } from "lucide-react";
import { downloadSignedFile } from "@/components/chat/fileDownload";

interface VideoViewerProps {
  /** Already-resolved signed URL for the video. */
  url: string;
  fileName: string;
  senderName: string;
  timestamp: string;
  onClose: () => void;
}

export function VideoViewer({ url, fileName, senderName, timestamp, onClose }: VideoViewerProps) {
  const [visible, setVisible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [savedNote, setSavedNote] = useState("");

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
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleClose]);

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    const ok = await downloadSignedFile(url, fileName || "video");
    setDownloading(false);
    if (ok) {
      setSavedNote("Saved");
      setTimeout(() => setSavedNote(""), 2000);
    } else {
      setSavedNote("Couldn't save — try again");
      setTimeout(() => setSavedNote(""), 3000);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[200] flex flex-col"
      style={{
        background: "rgba(0,0,0,0.96)",
        opacity: visible ? 1 : 0,
        transition: "opacity 180ms ease-out",
      }}
      role="dialog"
      aria-label={fileName || "Video"}
    >
      {/* Top bar: file name + sender/time, close. */}
      <div className="flex items-center justify-between gap-3 px-4 pt-5 pb-3 relative z-10">
        <div className="text-white min-w-0">
          <div className="text-body font-semibold truncate">{fileName || "Video"}</div>
          <div className="text-caption text-white/60 truncate">
            {senderName} · {timestamp}
          </div>
        </div>
        <button
          onClick={handleClose}
          className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 active:scale-95 transition-transform"
          style={{ background: "rgba(255,255,255,0.15)" }}
          aria-label="Close video viewer"
        >
          <X size={20} color="white" strokeWidth={2} />
        </button>
      </div>

      {/* Centre: the video, with the device's own player controls. */}
      <div className="flex-1 flex items-center justify-center overflow-hidden relative min-h-0 px-4">
        {loading && !error && (
          <div className="absolute flex items-center gap-2 text-white/70">
            <Loader2 size={18} className="animate-spin" />
            <span className="text-body">Opening video…</span>
          </div>
        )}
        {error ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-white text-body font-semibold">Couldn&apos;t play this video</p>
            <p className="text-white/60 text-body">The file may be damaged, or your phone can&apos;t play this format.</p>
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
        ) : (
          <video
            src={url}
            controls
            autoPlay
            playsInline
            preload="auto"
            onLoadedData={() => setLoading(false)}
            onError={() => {
              setLoading(false);
              setError(true);
            }}
            className="max-w-full max-h-full rounded-[8px]"
            style={{ opacity: loading ? 0 : 1, transition: "opacity 200ms ease-out", background: "black" }}
            aria-label={fileName || "Video"}
          />
        )}
      </div>

      {/* Bottom bar: Save. */}
      {!error && (
        <div className="px-4 pb-7 pt-3 relative z-10">
          <div className="flex items-center justify-center gap-6">
            <button
              onClick={handleDownload}
              disabled={downloading}
              aria-label="Download video"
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
