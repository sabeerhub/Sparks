"use client";

/**
 * My Sparks — points total + "Why I earned" history (migration 0050).
 *
 * Mirrors the approved preview (space `sparks-points-preview`): one
 * narrow centred column, "Your Sparks" caption above the big total,
 * history rows with the reason on the left and the blue amount on
 * the right, then the plain-words earning rules. Real data only —
 * the total and rows come from the owner's own ledger; nothing here
 * is invented. Other people never see this screen for you: your
 * total and history are yours alone.
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { getMySparkHistory, getMySparkTotal } from "@/services/points-service";
import type { SparkPointEvent } from "@/types";

function formatDate(createdAt: string): string {
  if (!createdAt) return "";
  return new Date(createdAt).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function RuleRow({ text, amount }: { text: string; amount: string }) {
  return (
    <p
      className="text-body py-2"
      style={{ color: "var(--color-gray-1)" }}
    >
      {text}{" "}
      <span
        className="font-semibold"
        style={{ color: "var(--color-black)" }}
      >
        {amount}
      </span>
    </p>
  );
}

export default function MySparksPage() {
  const router = useRouter();
  const [total, setTotal] = useState<number | null>(null);
  const [events, setEvents] = useState<SparkPointEvent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const [t, h] = await Promise.all([
        getMySparkTotal(),
        getMySparkHistory(50),
      ]);
      setTotal(t);
      setEvents(h);
      setLoading(false);
    })();
  }, []);

  return (
    <div className="app-surface h-full w-full flex flex-col overflow-hidden relative">
      <StatusBar />

      {/* Top bar — back left, "Sparks" centred. */}
      <div className="flex items-center justify-between px-4 pt-3 relative z-10 flex-shrink-0">
        <button
          onClick={() => router.back()}
          className="glass pressable w-11 h-11 rounded-full flex items-center justify-center"
          aria-label="Back"
        >
          <ChevronLeft size={22} color="var(--color-blue)" strokeWidth={2} />
        </button>
        <span
          className="text-body font-semibold truncate"
          style={{ color: "var(--color-black)" }}
        >
          Sparks
        </span>
        <span className="w-11 h-11 flex-shrink-0" aria-hidden />
      </div>

      <div className="flex-1 overflow-y-auto relative z-10">
        <div className="w-full max-w-[480px] mx-auto px-4 pb-24 pt-6">
          {loading || total === null ? (
            <div className="flex flex-col items-center pt-6">
              <div
                className="h-4 w-24 rounded-full mb-3 animate-pulse"
                style={{ background: "var(--color-gray-3)" }}
              />
              <div
                className="h-11 w-40 rounded-full animate-pulse"
                style={{ background: "var(--color-gray-3)" }}
              />
            </div>
          ) : (
            <>
              {/* Total — like the preview: small caption, big number. */}
              <p
                className="text-center text-caption"
                style={{ color: "var(--color-gray-1)" }}
              >
                Your Sparks
              </p>
              <h1
                className="text-center font-bold mt-1"
                style={{
                  color: "var(--color-black)",
                  fontSize: 42,
                  lineHeight: "52px",
                }}
              >
                {total.toLocaleString()} Sparks
              </h1>

              {/* History — "Why I earned". */}
              <h2
                className="text-body font-semibold mt-8"
                style={{ color: "var(--color-black)" }}
              >
                Why I earned
              </h2>
              {events.length === 0 ? (
                <p
                  className="text-body mt-3"
                  style={{ color: "var(--color-gray-1)" }}
                >
                  No Sparks yet. Complete your profile to earn your first
                  100.
                </p>
              ) : (
                <div className="mt-1">
                  {events.map((event, i) => (
                    <div
                      key={event.id}
                      className="flex items-start justify-between gap-4 py-3"
                      style={{
                        borderBottom:
                          i < events.length - 1
                            ? "1px solid var(--color-gray-3)"
                            : "none",
                      }}
                    >
                      <div className="min-w-0">
                        <p
                          className="text-body"
                          style={{ color: "var(--color-black)" }}
                        >
                          {event.reason}
                        </p>
                        <p
                          className="text-caption mt-0.5"
                          style={{ color: "var(--color-gray-1)" }}
                        >
                          {formatDate(event.created_at)}
                        </p>
                      </div>
                      <span
                        className="text-body font-semibold flex-shrink-0"
                        style={{ color: "var(--color-blue)" }}
                      >
                        +{event.amount.toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Rules — "How you earn". */}
              <h2
                className="text-body font-semibold mt-8"
                style={{ color: "var(--color-black)" }}
              >
                How you earn
              </h2>
              <div className="mt-1">
                <RuleRow text="Complete your profile —" amount="+100, once." />
                <RuleRow
                  text="Accept a genuine Spark Request —"
                  amount="+25."
                />
                <RuleRow
                  text="A meaningful daily chat —"
                  amount="+10, once a day per person."
                />
                <RuleRow
                  text="Voice call +50 and video call +100, when answered and at least 60 seconds."
                  amount=""
                />
                <RuleRow
                  text="Verified accounts earn 5 times all of these."
                  amount=""
                />
                <p
                  className="text-body py-2"
                  style={{ color: "var(--color-gray-1)" }}
                >
                  No streaks. No buying points. Points have no monetary
                  value.
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
