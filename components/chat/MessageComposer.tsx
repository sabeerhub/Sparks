/**
 * components/chat/MessageComposer.tsx
 */
"use client";

import { useState, useRef, useEffect } from "react";
import { Paperclip, Smile, Send, Mic, Trash2, Lock, ChevronLeft, Image as ImageIcon, FileText, Video as VideoIcon, X } from "lucide-react";
import { sendMediaMessage, MAX_MEDIA_BYTES } from "@/services/media-service";
import { chatCache } from "@/lib/storage";

interface MessageComposerProps {
  chatId: string;
  onSend: (text: string) => void;
  onTyping: () => void;
}

const LOCK_THRESHOLD = 80;
const CANCEL_THRESHOLD = 100;
const WAVEFORM_BARS = 28;

/** v1.9.0 — emoji are grouped by category with a plain name each,
    so the desktop picker can offer categories + search instead of
    one flat row of ~20 emojis stretched across the screen. */
const EMOJI_CATEGORIES: { label: string; emojis: { e: string; name: string }[] }[] = [
  {
    label: "Smileys",
    emojis: [
      { e: "😀", name: "grinning happy" },
      { e: "😂", name: "joy tears laughing" },
      { e: "😊", name: "smiling blush" },
      { e: "😍", name: "heart eyes love" },
      { e: "😉", name: "wink" },
      { e: "😎", name: "cool sunglasses" },
      { e: "🤔", name: "thinking" },
      { e: "😢", name: "crying sad tears" },
      { e: "😡", name: "angry mad" },
      { e: "🥳", name: "party celebrating" },
      { e: "😴", name: "sleepy tired" },
      { e: "🤯", name: "mind blown wow" },
    ],
  },
  {
    label: "Hearts",
    emojis: [
      { e: "❤️", name: "red heart love" },
      { e: "💙", name: "blue heart" },
      { e: "💚", name: "green heart" },
      { e: "💜", name: "purple heart" },
      { e: "💯", name: "hundred points" },
      { e: "🔥", name: "fire hot" },
      { e: "✨", name: "sparkles stars" },
    ],
  },
  {
    label: "Hands",
    emojis: [
      { e: "👍", name: "thumbs up like" },
      { e: "👏", name: "clap applause" },
      { e: "🙏", name: "pray thanks please" },
      { e: "👋", name: "wave hello" },
      { e: "🤝", name: "handshake deal" },
      { e: "🙌", name: "raising hands celebrate" },
    ],
  },
  {
    label: "Fun",
    emojis: [
      { e: "🎉", name: "party popper celebrate" },
      { e: "🎊", name: "confetti" },
      { e: "🎂", name: "birthday cake" },
      { e: "🎁", name: "gift present" },
      { e: "⚽", name: "soccer football" },
      { e: "🎵", name: "music note song" },
    ],
  },
];
/** The flat list the phone picker still shows — one quick row. */
const EMOJI_FLAT: string[] = EMOJI_CATEGORIES.flatMap((c) => c.emojis.map((x) => x.e)).slice(0, 20);

export function MessageComposer({ chatId, onSend, onTyping }: MessageComposerProps) {
  const [text, setText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [locked, setLocked] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [dragX, setDragX] = useState(0);
  const [dragY, setDragY] = useState(0);
  const [liveLevels, setLiveLevels] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [showEmoji, setShowEmoji] = useState(false);
  const [emojiQuery, setEmojiQuery] = useState("");
  const [emojiCategory, setEmojiCategory] = useState(0);
  // v1.10.0 — tapping + now opens a visible sheet first (Photo /
  // Document), instead of jumping straight to the OS file dialog: the
  // tap used to give zero visible feedback, so on a slow device — and
  // to the cloud-browser check — it looked dead. Picking an option
  // then opens the picker with the right file types.
  const [showAttach, setShowAttach] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pointerStartRef = useRef({ x: 0, y: 0 });
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const lockedRef = useRef(false);
  const cancelledRef = useRef(false);
  const recordingRef = useRef(false);
  const dragXRef = useRef(0);

  const handleSend = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setText("");
    setShowEmoji(false);
    // Shrink back to one line after sending.
    if (inputRef.current) inputRef.current.style.height = "auto";
    inputRef.current?.focus();
  };

  // Auto-grow the composer up to ~5 lines, then scroll inside it.
  const autoGrow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  };

  // v1.8.0 — re-measure after every text change, not just keystrokes:
  // picking an emoji and sending both change the text without a
  // keystroke, and the old code left the pill at the previous height
  // until the next typed character — the placeholder sat in a pill
  // that was the wrong size.
  useEffect(() => {
    if (inputRef.current) autoGrow(inputRef.current);
  }, [text]);

  const handleEmojiPick = (emoji: string) => {
    setText((t) => t + emoji);
    inputRef.current?.focus();
  };

  const handleAttachClick = () => setShowAttach(true);

  const chooseAttach = (kind: "photo" | "document" | "video") => {
    setShowAttach(false);
    const input = fileInputRef.current;
    if (!input) return;
    input.accept =
      kind === "photo"
        ? "image/*"
        : kind === "video"
          ? "video/*,.mov,.mp4"
          : "application/pdf,.doc,.docx,.zip,.rar,.txt,.csv,.xlsx";
    input.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (file.size > MAX_MEDIA_BYTES) {
      setError("File must be smaller than 25MB.");
      return;
    }

    setUploading(true);
    setError("");
    try {
      const sent = await sendMediaMessage({
        chatId,
        file,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
      });
      await chatCache.upsertMessage(chatId, sent);
    } catch {
      setError("Couldn't send file. Please try again.");
    } finally {
      setUploading(false);
    }
  };

  const startLiveWaveform = (stream: MediaStream) => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;

      const data = new Uint8Array(analyser.frequencyBinCount);
      let lastSample = 0;

      const loop = (time: number) => {
        if (!analyserRef.current) return;
        if (time - lastSample > 90) {
          lastSample = time;
          analyserRef.current.getByteFrequencyData(data);
          const avg = data.reduce((sum, v) => sum + v, 0) / data.length;
          setLiveLevels((prev) => {
            const next = [...prev, Math.max(0.08, avg / 255)];
            return next.length > WAVEFORM_BARS ? next.slice(next.length - WAVEFORM_BARS) : next;
          });
        }
        rafRef.current = requestAnimationFrame(loop);
      };
      rafRef.current = requestAnimationFrame(loop);
    } catch {
      // Waveform is purely visual — recording still works without it.
    }
  };

  const stopLiveWaveform = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    analyserRef.current = null;
    setLiveLevels([]);
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      cancelledRef.current = false;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        stopLiveWaveform();
        if (timerRef.current) clearInterval(timerRef.current);
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        setRecording(false);
        recordingRef.current = false;
        setLocked(false);
        lockedRef.current = false;
        setRecordSeconds(0);
        setDragX(0);
        dragXRef.current = 0;
        setDragY(0);

        if (cancelledRef.current) return;

        setUploading(true);
        try {
          const sent = await sendMediaMessage({
            chatId,
            file: blob,
            fileName: `voice-note-${Date.now()}.webm`,
            mimeType: "audio/webm",
          });
          await chatCache.upsertMessage(chatId, sent);
        } catch {
          setError("Couldn't send voice note.");
        } finally {
          setUploading(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      startLiveWaveform(stream);
      setRecording(true);
      recordingRef.current = true;
      setRecordSeconds(0);
      timerRef.current = setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    } catch {
      setError("Microphone access denied.");
    }
  };

  const stopRecording = () => mediaRecorderRef.current?.stop();

  const cancelRecording = () => {
    if (mediaRecorderRef.current) {
      cancelledRef.current = true;
      mediaRecorderRef.current.stop();
    }
  };

  const handleMicPointerDown = (e: React.PointerEvent) => {
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
    startRecording();
  };

  // Tracked on `window`, not the mic button — the button unmounts the
  // instant `recording` becomes true (replaced by the floating recording
  // bar), so listeners attached to it stop receiving events mid-gesture.
  // Window-level listeners keep tracking the same physical pointer
  // regardless of what re-renders underneath it.
  useEffect(() => {
    if (!recording) return;

    const onMove = (e: PointerEvent) => {
      if (lockedRef.current) return;
      const dx = Math.min(0, e.clientX - pointerStartRef.current.x);
      const dy = Math.min(0, e.clientY - pointerStartRef.current.y);
      dragXRef.current = dx;
      setDragX(dx);
      setDragY(dy);

      if (dy <= -LOCK_THRESHOLD) {
        lockedRef.current = true;
        setLocked(true);
        setDragX(0);
        dragXRef.current = 0;
        setDragY(0);
      }
    };

    const onUp = () => {
      if (lockedRef.current) return; // locked: stays recording until Send/Delete tapped
      if (dragXRef.current <= -CANCEL_THRESHOLD) {
        cancelRecording();
      } else {
        stopRecording();
      }
      setDragX(0);
      dragXRef.current = 0;
      setDragY(0);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  const formatDuration = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${sec.toString().padStart(2, "0")}`;
  };

  const cancelOpacity = Math.max(0, 1 - Math.abs(dragX) / CANCEL_THRESHOLD);
  const lockProgress = Math.min(1, Math.abs(dragY) / LOCK_THRESHOLD);

  if (recording) {
    return (
      <div className="relative px-3 py-2 border-t glass" style={{ borderColor: "rgba(255,255,255,0.6)" }}>
        {!locked && (
          <div
            className="absolute right-6 flex flex-col items-center gap-1"
            style={{
              bottom: `calc(100% + ${8 + lockProgress * 24}px)`,
              opacity: 1 - lockProgress * 0.3,
              transition: dragY === 0 ? "bottom 200ms ease-out" : "none",
            }}
          >
            <div className="glass w-9 h-9 rounded-full flex items-center justify-center">
              <Lock size={16} color="var(--color-blue)" strokeWidth={2} />
            </div>
          </div>
        )}

        <div
          className="flex items-center gap-3"
          style={{ transform: `translateX(${locked ? 0 : dragX}px)`, transition: dragX === 0 ? "transform 200ms ease-out" : "none" }}
        >
          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: "var(--color-red)" }} />
          <span className="text-body font-medium flex-shrink-0">{formatDuration(recordSeconds)}</span>

          <div className="flex-1 flex items-center gap-[2px] h-8 overflow-hidden">
            {liveLevels.map((level, i) => (
              <span
                key={i}
                className="flex-1 rounded-full flex-shrink-0"
                style={{ height: `${Math.max(level * 26, 3)}px`, background: "var(--color-red)", opacity: 0.4 + level * 0.6 }}
              />
            ))}
          </div>

          {!locked && (
            <span className="text-caption flex items-center gap-1 flex-shrink-0" style={{ color: "var(--color-gray-1)", opacity: cancelOpacity }}>
              <ChevronLeft size={14} strokeWidth={2} /> Slide to cancel
            </span>
          )}
        </div>

        {locked && (
          <div className="flex items-center justify-end gap-3 mt-2">
            <button onClick={cancelRecording} aria-label="Delete recording" className="w-11 h-11 rounded-full flex items-center justify-center">
              <Trash2 size={20} color="var(--color-red)" strokeWidth={1.8} />
            </button>
            <button
              onClick={stopRecording}
              className="w-11 h-11 rounded-full flex items-center justify-center"
              style={{ background: "var(--color-blue)" }}
              aria-label="Send voice note"
            >
              <Send size={22} color="white" strokeWidth={2} />
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative">
      {showAttach && (
        <>
          {/* Phone: bottom sheet. Desktop: small popover above the + button. */}
          <div className="fixed inset-0 z-50 md:hidden" style={{ background: "rgba(0,0,0,0.3)" }} onClick={() => setShowAttach(false)}>
            <div
              className="glass-strong absolute left-4 right-4 bottom-20 rounded-3xl overflow-hidden shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <AttachSheetBody onChoose={chooseAttach} onClose={() => setShowAttach(false)} />
            </div>
          </div>
          <div className="hidden md:block fixed inset-0 z-40" onClick={() => setShowAttach(false)} />
          <div className="hidden md:block absolute bottom-full left-3 mb-2 w-60 glass-strong rounded-3xl overflow-hidden shadow-2xl z-50">
            <AttachSheetBody onChoose={chooseAttach} onClose={() => setShowAttach(false)} />
          </div>
        </>
      )}
      {error && (
        <div className="px-4 py-1.5 flex items-center gap-2" style={{ color: "var(--color-red)", background: "rgba(255,59,48,0.08)" }}>
          <span className="flex-1 text-caption text-center">{error}</span>
          <button onClick={() => setError("")} aria-label="Dismiss error" className="w-11 h-11 -my-1 -mr-2 rounded-full flex items-center justify-center flex-shrink-0">
            <X size={16} color="var(--color-red)" strokeWidth={2} />
          </button>
        </div>
      )}
      {showEmoji && (
        <div className="px-3 pt-2 pb-1 border-t" style={{ borderColor: "var(--color-gray-2)" }}>
          {/* Phone: one quick row, as before. */}
          <div className="flex flex-wrap gap-1 md:hidden">
            {EMOJI_FLAT.map((emoji) => (
              <button
                key={emoji}
                onClick={() => handleEmojiPick(emoji)}
                aria-label={`Insert ${emoji}`}
                className="w-11 h-11 flex items-center justify-center text-title rounded-xl active:bg-gray-100 active:scale-95 transition-transform duration-200"
              >
                {emoji}
              </button>
            ))}
          </div>
          {/* Desktop: search + categories + a real grid. */}
          <div className="hidden md:block py-2">
            <div className="glass-input flex items-center gap-2 rounded-full px-3 py-1.5 mb-2">
              <input
                value={emojiQuery}
                onChange={(e) => setEmojiQuery(e.target.value)}
                placeholder="Search emoji"
                aria-label="Search emoji"
                className="flex-1 outline-none text-body bg-transparent"
              />
            </div>
            <div className="flex items-center gap-1.5 mb-2 overflow-x-auto">
              {EMOJI_CATEGORIES.map((cat, i) => (
                <button
                  key={cat.label}
                  onClick={() => { setEmojiCategory(i); setEmojiQuery(""); }}
                  aria-pressed={emojiCategory === i && !emojiQuery}
                  className="pressable px-3 py-1 rounded-full text-caption font-semibold whitespace-nowrap"
                  style={emojiCategory === i && !emojiQuery
                    ? { background: "var(--color-blue)", color: "#fff" }
                    : { background: "var(--color-gray-3)", color: "var(--color-gray-1)" }}
                >
                  {cat.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-8 gap-1 max-h-[240px] overflow-y-auto pr-1">
              {(emojiQuery.trim()
                ? EMOJI_CATEGORIES.flatMap((c) => c.emojis).filter((x) => x.name.includes(emojiQuery.trim().toLowerCase()))
                : EMOJI_CATEGORIES[emojiCategory]?.emojis ?? []
              ).map((item) => (
                <button
                  key={item.e}
                  onClick={() => handleEmojiPick(item.e)}
                  aria-label={`Insert ${item.name}`}
                  title={item.name}
                  className="aspect-square flex items-center justify-center text-title rounded-xl hover:bg-black/5 active:scale-95 transition-transform"
                >
                  {item.e}
                </button>
              ))}
              {emojiQuery.trim() && EMOJI_CATEGORIES.flatMap((c) => c.emojis).filter((x) => x.name.includes(emojiQuery.trim().toLowerCase())).length === 0 && (
                <p className="col-span-8 text-caption text-center py-4" style={{ color: "var(--color-gray-1)" }}>
                  No emoji match “{emojiQuery.trim()}”
                </p>
              )}
            </div>
          </div>
        </div>
      )}
      {/* v1.3.0: glass composer bar, glass pill input, 8/16px spacing, pill input, safe-area bottom padding. */}
      <div className="glass px-4 py-2 border-t flex items-end gap-2" style={{ borderColor: "rgba(255,255,255,0.6)", paddingBottom: "max(8px, env(safe-area-inset-bottom, 0px))" }}>
        <button className="pressable mb-1.5 w-11 h-11 -ml-2 flex items-center justify-center flex-shrink-0" onClick={handleAttachClick} aria-label="Attach file" disabled={uploading}>
          {uploading ? (
            <div className="w-[22px] h-[22px] rounded-full border-2 animate-spin" style={{ borderColor: "var(--color-gray-3)", borderTopColor: "var(--color-blue)" }} />
          ) : (
            <Paperclip size={22} color="var(--color-gray-1)" strokeWidth={1.8} />
          )}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          // Visually hidden but still rendered — a `display: none`
          // input is a known flaky target for programmatic clicks in
          // some mobile WebViews; 1px + transparent never is.
          style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
          aria-hidden
          tabIndex={-1}
          onChange={handleFileChange}
        />

        <div
          className="glass-input no-focus-ring flex-1 flex items-end rounded-full px-4 py-2"
        >
          <textarea
            ref={inputRef}
            value={text}
            rows={1}
            onChange={(e) => {
              setText(e.target.value);
              autoGrow(e.target);
              onTyping();
            }}
            onKeyDown={(e) => {
              // Enter sends, Shift+Enter is a new line — like every flagship chat app.
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Message..."
            aria-label="Message"
            enterKeyHint="send"
            className="composer-textarea flex-1 outline-none text-body bg-transparent resize-none overflow-y-auto"
            style={{
              color: "var(--color-black)",
              maxHeight: 132,
              lineHeight: "24px",
              // Belt and braces with the globals.css input rule: no
              // border, no outline, no shadow on the typing area itself
              // — the text sits directly in the clean pill.
              outline: "none",
              border: "none",
              boxShadow: "none",
            }}
          />
          <button
            className="ml-2 w-11 h-11 -mr-2 flex items-center justify-center flex-shrink-0"
            aria-label="Emoji"
            aria-expanded={showEmoji}
            onClick={() => setShowEmoji((s) => !s)}
          >
            <Smile size={20} color={showEmoji ? "var(--color-blue)" : "var(--color-gray-1)"} strokeWidth={1.8} />
          </button>
        </div>

        {text ? (
          <button
            onClick={handleSend}
            className="w-11 h-11 rounded-full flex items-center justify-center mb-1.5 flex-shrink-0 active:scale-95 transition-transform duration-200"
            style={{ background: "var(--color-blue)" }}
            aria-label="Send"
          >
            <Send size={16} color="white" strokeWidth={2} />
          </button>
        ) : (
          <button
            className="mb-1.5 w-11 h-11 -mr-2 flex items-center justify-center flex-shrink-0 active:scale-110 transition-transform touch-none"
            aria-label="Record voice note"
            onPointerDown={handleMicPointerDown}
          >
            <Mic size={22} color="var(--color-gray-1)" strokeWidth={1.8} />
          </button>
        )}
      </div>
    </div>
  );
}

/** The attach sheet's rows, shared by the phone sheet and the desktop
    popover. Plain words only, no emoji — system labels stay plain. */
function AttachSheetBody({ onChoose, onClose }: { onChoose: (kind: "photo" | "document" | "video") => void; onClose: () => void }) {
  const rows = [
    { kind: "photo" as const, icon: ImageIcon, label: "Photo" },
    { kind: "video" as const, icon: VideoIcon, label: "Video" },
    { kind: "document" as const, icon: FileText, label: "Document" },
  ];
  return (
    <>
      {rows.map((row) => (
        <button
          key={row.kind}
          className="w-full flex items-center justify-between px-4 py-4 border-b active:bg-white/40 transition-colors"
          style={{ borderColor: "var(--color-gray-2)" }}
          onClick={() => onChoose(row.kind)}
        >
          <span className="text-body font-medium" style={{ color: "var(--color-black)" }}>
            {row.label}
          </span>
          <row.icon size={20} color="var(--color-gray-1)" strokeWidth={2} />
        </button>
      ))}
      <button
        className="w-full py-4 text-body font-semibold text-center active:opacity-60 transition-opacity"
        style={{ color: "var(--color-blue)" }}
        onClick={onClose}
      >
        Cancel
      </button>
    </>
  );
}
