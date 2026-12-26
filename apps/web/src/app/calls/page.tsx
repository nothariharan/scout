"use client";

import { useEffect, useRef, useState } from "react";

type Call = {
  call_id: string;
  listing_id: string;
  listing_name: string;
  phone?: string;
  state: "queued" | "in_progress" | "completed";
  transcript?: string;
  outcome?: { status?: string; reason?: string };
  provider?: string;
};

const stateLabel: Record<Call["state"], string> = {
  queued: "Queued",
  in_progress: "Live",
  completed: "Complete",
};

function requirementId() {
  return localStorage.getItem("scout_requirement_id") ??
    localStorage.getItem("scout_real_estate_requirement_id") ??
    localStorage.getItem("scout_moving_requirement_id");
}

export default function CallsPage() {
  const [calls, setCalls] = useState<Call[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);

  const refresh = useRef<(() => void) | null>(null);

  useEffect(() => {
    let selected = requirementId();
    const reads = new Set<AbortController>();
    let polls = 0;
    let retryAfter = 2;
    let burst: number | undefined;
    let pending = false;
    let disposed = false;

    function cancel() {
      for (const read of reads) read.abort();
      reads.clear();
      retryAfter = 2;
      pending = false;
    }

    async function load(source: "event" | "poll" | "manual" = "event") {
      if (disposed) return;
      window.clearTimeout(burst);
      burst = undefined;
      const id = requirementId();
      if (id !== selected) {
        cancel();
        selected = id;
        setCalls([]);
        setRefreshedAt(null);
        setError(null);
        setLoading(true);
      }
      if (!id) {
        setError("No confirmed outcome. Tell Scout what you need before starting calls.");
        setLoading(false);
        return;
      }
      if (reads.size && (source === "event" || (source === "manual" && polls === 0))) {
        pending = true;
        return;
      }
      // Allow a second read after two missed polls. Keep the oldest response
      // eligible on slow links and give each recovery attempt more time.
      if (reads.size && source === "poll" && ++polls < retryAfter) return;
      if (reads.size === 2) {
        const [, retry] = reads;
        reads.delete(retry);
        retry.abort();
        retryAfter = source === "poll" ? retryAfter + 2 : 2;
      }
      polls = 0;
      const request = new AbortController();
      reads.add(request);
      pending = false;

      let calls: Call[] = [];
      let error: string | null = null;
      try {
        const response = await fetch(`/api/orchestrator/requirements/${id}/calls`, {
          cache: "no-store", signal: request.signal,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Could not load conversations.");
        calls = result.calls ?? [];
      } catch (cause) {
        error = cause instanceof Error ? cause.message : "Could not load conversations.";
      }
      if (!reads.has(request)) return;
      if (requirementId() !== id) return void load();
      const [first, second] = reads;
      reads.delete(request);
      if (error === null) {
        // Only a successful newer read can supersede the original.
        if (request === second) {
          reads.delete(first);
          first.abort();
        }
        retryAfter = 2;
        setCalls(calls);
        setRefreshedAt(new Date().toLocaleTimeString());
      } else if (second && request === first) return;
      setLoading(false);
      setError(error);
      if (pending && !reads.size) void load();
    }

    // Let the initial snapshot and adjacent events share a read without extending the wait.
    function schedule() {
      if (disposed) return;
      if (reads.size) void load();
      else burst ??= window.setTimeout(() => void load(), 32);
    }

    refresh.current = () => void load("manual");
    schedule();
    const timer = window.setInterval(() => void load("poll"), 5000);
    const events = new EventSource("/api/orchestrator/events");
    events.onmessage = schedule;
    events.onerror = () => events.close();
    return () => {
      disposed = true;
      refresh.current = null;
      window.clearTimeout(burst);
      window.clearInterval(timer);
      events.onmessage = null;
      events.close();
      cancel();
    };
  }, []);

  const live = calls.filter((call) => call.state === "in_progress").length;
  const complete = calls.filter((call) => call.state === "completed").length;

  return (
    <div className="state-page">
      <header className="state-page-head">
        <div>
          <p>OUTBOUND CONVERSATIONS</p>
          <h1>Every call, follow-up, and outcome.</h1>
          <span>
            {live
              ? `${live} live conversation${live === 1 ? "" : "s"}.`
              : `${complete} completed conversation${complete === 1 ? "" : "s"}.`}
          </span>
        </div>
        <div className="state-actions">
          <button onClick={() => refresh.current?.()} className="btn-ghost">Refresh</button>
          <a href="/report" className="btn">View results</a>
        </div>
      </header>

      {error && <p className="state-error">{error}</p>}
      {!error && (
        <p className="state-refresh">
          {refreshedAt ? `Updated ${refreshedAt} · refreshing every 5 seconds` : "Connecting to Scout..."}
        </p>
      )}

      <ol className="state-call-list">
        {loading && !calls.length && <li className="empty-targets">Loading conversations...</li>}
        {!loading && !calls.length && !error && (
          <li className="empty-targets">No targets have been dispatched. Choose targets first, then start calls.</li>
        )}
        {calls.map((call, index) => (
          <li key={call.call_id}>
            <span className="target-index">{String(index + 1).padStart(2, "0")}</span>
            <div>
              <strong>{call.listing_name}</strong>
              <small>{call.phone ?? "No public number"} · {call.call_id}</small>
              {call.transcript && <blockquote>{call.transcript}</blockquote>}
              {call.outcome?.reason && <p>{call.outcome.reason}</p>}
            </div>
            <div className="call-state">
              <span data-state={call.state}>
                {call.outcome?.status?.replace(/_/g, " ") ?? stateLabel[call.state]}
              </span>
              <small>{call.provider ?? "Not placed"}</small>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
