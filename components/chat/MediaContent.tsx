"use client";

import { useEffect, useState } from "react";
import { FileText, Play, Download, Check, FileArchive } from "lucide-react";
import { getMediaUrl } from "@/services/media-service";
import { VoiceMessagePlayer } from "@/components/chat/VoiceMessagePlayer";
import { ImageViewer, type ViewerImage } from "@/components/chat/ImageViewer";
import { PdfViewer } from "@/components/chat/PdfViewer";
import { DocViewer } from "@/components/chat/DocViewer";
import { VideoViewer } from "@/components/chat/VideoViewer";
import { downloadSignedFile } from "@/components/chat/fileDownload";
import { formatMessageTime } from "@/utils/helpers";

/** A file message is a real PDF when its name (or its storage path,
    which carries the same name) ends in .pdf. The upload route sniffs
    the bytes server-side, so a .pdf name here means a verified PDF. */
function isPdfFile(fileName: string, mediaPath: string): boolean {
  return /\.pdf$/i.test(fileName.trim()) || /\.pdf$/i.test(mediaPath.trim());
}

function extOf(fileName: string, mediaPath: string): string {
  const name = (fileName || mediaPath || "").trim();
  return name.split(".").pop()?.toLowerCase() ?? "";
}

/** Video by extension — for files sent before migration 0059 gave
    video its own content_type, and as a second check on 'file' rows. */
function isVideoFile(fileName: string, mediaPath: string): boolean {
  return ["mov", "mp4", "m4v", "3gp", "webm"].includes(extOf(fileName, mediaPath));
}

/** Documents with a real in-app viewer: TXT/CSV/DOCX/XLSX show
    their content, and old .doc gets an honest preview + Save. */
function isDocFile(fileName: string, mediaPath: string): boolean {
  return ["docx", "txt", "csv", "xlsx", "doc"].includes(extOf(fileName, mediaPath));
}

interface MediaContentProps {
  contentType: "image" | "file" | "voice" | "video";
  mediaPath: string;
  fileName: string;
  isMine: boolean;
  senderName: string;
  timestamp: string;
  /** All images in this chat, for prev/next in the viewer. Falls back to just this one. */
  viewerImages?: ViewerImage[];
  /** This image's position inside viewerImages. */
  viewerIndex?: number;
}

export function MediaContent({ contentType, mediaPath, fileName, isMine, senderName, timestamp, viewerImages, viewerIndex = 0 }: MediaContentProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [pdfViewerOpen, setPdfViewerOpen] = useState(false);
  const [docViewerOpen, setDocViewerOpen] = useState(false);
  const [videoViewerOpen, setVideoViewerOpen] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [savedNote, setSavedNote] = useState("");
  const isPdf = contentType === "file" && isPdfFile(fileName, mediaPath);
  const isVideo = contentType === "video" || (contentType === "file" && isVideoFile(fileName, mediaPath));
  const isDoc = contentType === "file" && !isPdf && !isVideo && isDocFile(fileName, mediaPath);
  const isArchive = contentType === "file" && ["zip", "rar"].includes(extOf(fileName, mediaPath));

  useEffect(() => {
    let cancelled = false;
    getMediaUrl(mediaPath).then((u) => { if (!cancelled) setUrl(u); });
    return () => { cancelled = true; };
  }, [mediaPath]);

  if (!url) {
    return (
      <div
        className="rounded-[22px] flex items-center justify-center animate-pulse"
        style={{ background: isMine ? "rgba(255,255,255,0.15)" : "var(--color-gray-3)", width: 200, height: contentType === "image" ? 200 : 60 }}
      >
        <div className="w-5 h-5 rounded-full border-2 animate-spin" style={{ borderColor: "rgba(0,0,0,0.1)", borderTopColor: isMine ? "white" : "var(--color-blue)" }} />
      </div>
    );
  }

  if (contentType === "image") {
    return (
      <>
        <button
          onClick={() => setViewerOpen(true)}
          onTouchStart={() => setPressed(true)}
          onTouchEnd={() => setPressed(false)}
          className="block rounded-[22px] overflow-hidden relative"
          style={{
            boxShadow: "0 2px 10px rgba(0,0,0,0.12)",
            transform: pressed ? "scale(0.97)" : "scale(1)",
            transition: "transform 120ms ease-out",
          }}
        >
          {!imageLoaded && (
            <div className="absolute inset-0 flex items-center justify-center" style={{ background: "var(--color-gray-3)", width: 220, height: 220 }}>
              <div className="w-5 h-5 rounded-full border-2 animate-spin" style={{ borderColor: "rgba(0,0,0,0.1)", borderTopColor: "var(--color-blue)" }} />
            </div>
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {/* v1.9.0 — thumbnails are bigger on desktop (was 240px, so
              document photos were illegible until opened). */}
          <img
            src={url}
            alt={fileName}
            loading="lazy"
            onLoad={() => setImageLoaded(true)}
            className="max-w-[240px] max-h-[300px] md:max-w-[360px] md:max-h-[420px] object-cover"
            style={{ opacity: imageLoaded ? 1 : 0, transition: "opacity 250ms ease-out" }}
          />
        </button>
        {viewerOpen && (
          <ImageViewer
            images={
              viewerImages ?? [
                { path: mediaPath, url, senderName, timestamp, fileName },
              ]
            }
            index={viewerImages ? viewerIndex : 0}
            onClose={() => setViewerOpen(false)}
          />
        )}
      </>
    );
  }

  if (contentType === "voice") {
    return <VoiceMessagePlayer url={url} isMine={isMine} />;
  }

  // "video" — MOV from iPhone, MP4, 3GP. Inline first frame with a
  // play button; tapping opens the full-screen in-app player.
  if (isVideo) {
    return (
      <>
        <button
          onClick={() => setVideoViewerOpen(true)}
          onTouchStart={() => setPressed(true)}
          onTouchEnd={() => setPressed(false)}
          aria-label={`Play video ${fileName}`}
          className="block rounded-[22px] overflow-hidden relative"
          style={{
            boxShadow: "0 2px 10px rgba(0,0,0,0.12)",
            transform: pressed ? "scale(0.97)" : "scale(1)",
            transition: "transform 120ms ease-out",
            background: "black",
          }}
        >
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video
            src={url}
            preload="metadata"
            muted
            playsInline
            className="max-w-[240px] max-h-[300px] md:max-w-[360px] md:max-h-[420px] object-cover block"
          />
          <span
            className="absolute inset-0 flex items-center justify-center"
            aria-hidden
          >
            <span
              className="w-14 h-14 rounded-full flex items-center justify-center"
              style={{ background: "rgba(0,0,0,0.55)" }}
            >
              <Play size={26} color="white" fill="white" strokeWidth={2} />
            </span>
          </span>
          <span
            className="absolute bottom-2 left-3 right-3 text-body font-medium truncate text-left"
            style={{ color: "white", textShadow: "0 1px 4px rgba(0,0,0,0.6)" }}
          >
            {fileName}
          </span>
        </button>
        {videoViewerOpen && (
          <VideoViewer
            url={url}
            fileName={fileName}
            senderName={senderName}
            timestamp={timestamp}
            onClose={() => setVideoViewerOpen(false)}
          />
        )}
      </>
    );
  }

  // "file" — PDF opens in the in-app viewer; documents open in the
  // in-app document viewer. Both look like the same tap row.
  if (isPdf || isDoc) {
    const openViewer = () => (isPdf ? setPdfViewerOpen(true) : setDocViewerOpen(true));
    return (
      <>
        <button
          onClick={openViewer}
          onTouchStart={() => setPressed(true)}
          onTouchEnd={() => setPressed(false)}
          aria-label={`View ${isPdf ? "PDF" : "document"} ${fileName}`}
          className="flex items-center gap-3 rounded-[22px] px-4 py-3 active:scale-[0.98] transition-transform text-left"
          style={{ background: isMine ? "var(--color-blue)" : "var(--color-bubble-theirs)", backdropFilter: isMine ? undefined : "blur(12px) saturate(160%)", border: isMine ? "none" : "1px solid var(--color-glass-edge)", minWidth: 200, boxShadow: "0 2px 10px rgba(0,0,0,0.08)", transform: pressed ? "scale(0.98)" : "scale(1)" }}
        >
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
            style={{ background: isMine ? "rgba(255,255,255,0.2)" : "rgba(0,122,255,0.15)" }}
          >
            <FileText size={16} color={isMine ? "white" : "var(--color-blue)"} strokeWidth={1.8} />
          </div>
          <span
            className="text-body font-medium truncate"
            style={{ color: isMine ? "white" : "var(--color-black)" }}
          >
            {fileName}
          </span>
        </button>
        {pdfViewerOpen && (
          <PdfViewer
            url={url}
            fileName={fileName}
            senderName={senderName}
            timestamp={timestamp}
            onClose={() => setPdfViewerOpen(false)}
          />
        )}
        {docViewerOpen && (
          <DocViewer
            url={url}
            fileName={fileName}
            senderName={senderName}
            timestamp={timestamp}
            onClose={() => setDocViewerOpen(false)}
          />
        )}
      </>
    );
  }

  // Everything else — ZIP/RAR (no viewer, by Mustapha's call) and any
  // other file type: a clean download row. Tapping downloads the
  // file with a blob download — it never opens a raw URL in a tab.
  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    const ok = await downloadSignedFile(url, fileName || "file");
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
    <button
      onClick={handleDownload}
      disabled={downloading}
      aria-label={`Download ${fileName}`}
      className="flex items-center gap-3 rounded-[22px] px-4 py-3 active:scale-[0.98] transition-transform text-left disabled:opacity-70"
      style={{ background: isMine ? "var(--color-blue)" : "var(--color-bubble-theirs)", backdropFilter: isMine ? undefined : "blur(12px) saturate(160%)", border: isMine ? "none" : "1px solid var(--color-glass-edge)", minWidth: 200, boxShadow: "0 2px 10px rgba(0,0,0,0.08)" }}
    >
      <div
        className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
        style={{ background: isMine ? "rgba(255,255,255,0.2)" : "rgba(0,122,255,0.15)" }}
      >
        {isArchive ? (
          <FileArchive size={16} color={isMine ? "white" : "var(--color-blue)"} strokeWidth={1.8} />
        ) : (
          <FileText size={16} color={isMine ? "white" : "var(--color-blue)"} strokeWidth={1.8} />
        )}
      </div>
      <span
        className="text-body font-medium truncate flex-1"
        style={{ color: isMine ? "white" : "var(--color-black)" }}
      >
        {fileName}
      </span>
      <span className="flex-shrink-0 flex flex-col items-center" aria-hidden>
        {savedNote && savedNote !== "Couldn't save — try again" ? (
          <Check size={18} color={isMine ? "white" : "var(--color-blue)"} strokeWidth={2} />
        ) : (
          <Download size={18} color={isMine ? "white" : "var(--color-blue)"} strokeWidth={2} />
        )}
      </span>
      {savedNote && (
        <span className="sr-only">{savedNote}</span>
      )}
    </button>
  );
}
