"use client";

import { useEffect, useRef, useState } from "react";
import type { State } from "../src/engine/engine";
import { atStage, heldIds, toTicket, type Replay, type Ticket } from "../src/replay/ticket";
import { Strip, TicketView } from "./TicketView";

const ENGINE = "http://localhost:4206";
const DOWN = "The engine is not running. What is shown may be out of date.";

function Bench({ ticket, held }: { ticket: Ticket; held: string[] }) {
  return (
    <div className="bench">
      <TicketView ticket={ticket} />
      <aside>
        <section>
          <h2>What would have happened</h2>
          <p>{ticket.wouldHave}</p>
        </section>
        <section>
          <h2>Orders on hold: {held.length}</h2>
          {held.length > 0 ? (
            <ul className="mono">
              {held.map((id) => (
                <li key={id}>{id}</li>
              ))}
            </ul>
          ) : (
            <p>None waiting.</p>
          )}
        </section>
      </aside>
    </div>
  );
}

const NEXT_LABEL = ["Run the order", "Show the diagnosis", "Check the repair"];

function ReplayBench({ replays }: { replays: Replay[] }) {
  const [id, setId] = useState(replays[0]?.id ?? "");
  const [stage, setStage] = useState(0);
  const replay = replays.find((r) => r.id === id);
  const actions = useRef<HTMLDivElement>(null);
  const [moved, setMoved] = useState(0);
  // The pressed button disappears, so focus moves to the next one.
  useEffect(() => {
    if (moved > 0) actions.current?.querySelector("button")?.focus();
  }, [moved]);
  const go = (next: number) => {
    setStage(next);
    setMoved((n) => n + 1);
  };
  if (!replay) {
    return <p className="empty">No runs have been recorded yet. Recorded runs will play here.</p>;
  }
  const shown = atStage(replay, stage);
  const tested = replay.ticket.stamp === "Tested";
  return (
    <>
      <p className="replay-label">Replay of a recorded run, {replay.recorded}. Nothing here is live.</p>
      <fieldset>
        <legend>Choose how to break it</legend>
        {replays.map((r) => (
          <label key={r.id}>
            <input
              type="radio"
              name="failure"
              checked={r.id === id}
              onChange={() => {
                setId(r.id);
                setStage(0);
              }}
            />
            {r.label}
          </label>
        ))}
      </fieldset>
      <Strip failed={shown?.ticket.failedStep ?? null} green={replay.ticket.runStatus === "green"} />
      <p role="status" className="sr-only">
        {shown ? `Ticket stamp: ${shown.ticket.stamp}` : ""}
      </p>
      <div className="actions" ref={actions}>
        {stage < 3 && (
          <button key={stage} onClick={() => go(stage + 1)}>
            {NEXT_LABEL[stage]}
          </button>
        )}
        {stage === 3 && tested && replay.approved && <button onClick={() => go(4)}>Approve (replay)</button>}
        {stage === 4 && replay.rolledBack && (
          <button className="plain" onClick={() => go(5)}>
            Roll back (replay)
          </button>
        )}
        {stage > 0 && (
          <button className="plain" onClick={() => go(0)}>
            Start again
          </button>
        )}
      </div>
      {shown ? <Bench {...shown} /> : <p className="empty">The workflow is healthy. Break it and run an order.</p>}
    </>
  );
}

type LiveFailure = { label: string; order: unknown };

const fetchState = async () => (await (await fetch(`${ENGINE}/api/state`)).json()) as State;

function LiveBench({ token }: { token: string }) {
  const [state, setState] = useState<State | null>(null);
  const [failures, setFailures] = useState<LiveFailure[]>([]);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLParagraphElement>(null);
  /** The uid of the incident whose rollback was not confirmed. */
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  const [settled, setSettled] = useState(0);
  const stamp = state?.incident ? toTicket(state.incident).stamp : null;
  // Runs once per ticket action, after the new state is in. It never takes focus from somewhere else,
  // and never lands on the approval button, where a stray key press would deploy.
  useEffect(() => {
    if (settled === 0) return;
    const active = document.activeElement;
    if (active && active !== document.body && !actions.current?.contains(active)) return;
    const next = actions.current?.querySelector<HTMLButtonElement>("button:not([data-approve])");
    (next ?? aside.current)?.focus();
  }, [settled]);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const next = await fetchState();
        if (!stopped) {
          setState(next);
          setMessage((m) => (m === DOWN ? "" : m));
        }
      } catch {
        if (!stopped) setMessage(DOWN);
      }
    };
    void load();
    fetch(`${ENGINE}/api/failures`)
      .then((r) => r.json())
      .then((list: LiveFailure[]) => !stopped && setFailures(list))
      .catch(() => undefined);
    const timer = setInterval(() => void load(), 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);

  const post = async (path: string, body: unknown): Promise<boolean> => {
    setWorking(true);
    try {
      const reply = await fetch(`${ENGINE}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-session-token": token },
        body: JSON.stringify(body),
      });
      const outcome = (await reply.json()) as { ok: boolean; problem?: string };
      setMessage(outcome.ok ? "" : `Not done: ${outcome.problem ?? "unknown problem"}`);
      if (path === "/api/rollback") setUnconfirmed(outcome.ok ? null : (state?.incident?.uid ?? null));
      return outcome.ok;
    } catch {
      setMessage("The engine did not answer.");
      if (path === "/api/rollback") setUnconfirmed(state?.incident?.uid ?? null);
      return false;
    } finally {
      const ticketAction = ["/api/approve", "/api/reject", "/api/rollback", "/api/resolve"].includes(path);
      // The settled state is loaded first, so nothing acts on a state that is about to change.
      if (ticketAction) await fetchState().then(setState).catch(() => undefined);
      setWorking(false);
      if (ticketAction) setSettled((n) => n + 1);
    }
  };

  const breakIt = async (index: number, order: unknown) => {
    if (await post("/api/inject", { failure: index + 1 })) await post("/api/order", { order });
  };

  const incident = state?.incident ?? null;
  const ticket = incident ? toTicket(incident) : null;
  return (
    <>
      <p className="replay-label">Live on this computer. Invented shop, invented orders.</p>
      <div className="actions" role="group" aria-label="Choose how to break it">
        {failures.map((f, i) => (
          <button key={f.label} className="plain" disabled={working || state?.breakerOpen} onClick={() => void breakIt(i, f.order)}>
            {f.label}
          </button>
        ))}
      </div>
      <Strip failed={ticket?.failedStep ?? null} green={ticket?.runStatus === "green"} />
      <p role="status" className="message">
        {message}
      </p>
      <p role="status" className="sr-only">
        {stamp ? `Ticket stamp: ${stamp}` : state ? "No open ticket" : ""}
      </p>
      {/* Shown only while that incident could still be holding the repair. */}
      {unconfirmed !== null && incident?.uid === unconfirmed && (incident.status === "approved" || incident.status === "deploying") && (
        <p role="alert" className="replay-label">
          Rollback not confirmed. The live copy may still hold the repair.
        </p>
      )}
      <div className="actions" ref={actions}>
        {incident?.status === "tested" && (
          <>
            <button data-approve disabled={working} onClick={() => void post("/api/approve", { candidateHash: incident.candidateHash, liveHash: incident.liveHash })}>
              Approve and go live
            </button>
            <button className="plain" disabled={working} onClick={() => void post("/api/reject", {})}>
              Reject
            </button>
          </>
        )}
        {(incident?.status === "approved" || incident?.status === "deploying") && (
          <button className="plain" disabled={working} onClick={() => void post("/api/rollback", {})}>
            Roll back
          </button>
        )}
        {incident && ["needs_person", "rejected", "rolled_back"].includes(incident.status) && (
          <button disabled={working} onClick={() => void post("/api/resolve", {})}>
            A person has sorted this out
          </button>
        )}
      </div>
      {ticket && state ? <Bench ticket={ticket} held={heldIds(state)} /> : (
        <p className="empty" ref={aside} tabIndex={-1}>
          The workflow is healthy.
        </p>
      )}
    </>
  );
}

export function App() {
  const [replays, setReplays] = useState<Replay[] | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const given = new URLSearchParams(window.location.hash.slice(1)).get("token");
    if (given && window.location.hostname === "localhost" && window.location.port === "4106") {
      window.history.replaceState(null, "", window.location.pathname);
      setToken(given);
      return;
    }
    fetch("/replays.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("not found"))))
      .then(setReplays)
      .catch(() => setFailed(true));
  }, []);

  if (token) return <LiveBench token={token} />;
  if (failed) return <p className="empty">The recorded runs could not be loaded. Reload the page to try again.</p>;
  return replays ? <ReplayBench replays={replays} /> : <p className="empty">Loading</p>;
}
