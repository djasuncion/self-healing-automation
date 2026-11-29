import type { Ticket } from "../src/replay/ticket";

const STEPS = ["Order arrives", "Normalise order", "Get price", "Get discount", "Calculate total", "Reserve stock", "Create invoice"];

export function Strip({ failed, green }: { failed: string | null; green: boolean }) {
  return (
    <ol className="strip" aria-label="Order workflow">
      {STEPS.map((step) => (
        <li key={step} className={step === failed ? "failed" : undefined}>
          {step}
          {step === failed && <span className="flag">{green ? "Green, but wrong" : "Stopped here"}</span>}
        </li>
      ))}
    </ol>
  );
}

const REFUSERS = { policy: "the safety rules", ai: "the AI", person: "a person" };

export function TicketView({ ticket }: { ticket: Ticket }) {
  const passed = ticket.tests.filter((t) => t.passed).length;
  return (
    <article className="ticket" aria-label={`Repair ticket ${ticket.number}`}>
      <header>
        <p className="number">{ticket.number}</p>
        <p className="mono">Order {ticket.orderId}</p>
        <p className={`stamp stamp-${ticket.stamp.toLowerCase().replaceAll(" ", "-")}`}>
          {ticket.stamp}
        </p>
      </header>

      {ticket.unconfirmed && (
        <section className="refusal">
          <h2>Not confirmed yet</h2>
          <p>The live copy is not confirmed. It may hold the repair. New orders stay on hold.</p>
        </section>
      )}

      <section>
        <h2>Symptom</h2>
        <ul>
          {ticket.symptoms.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
        {ticket.runStatus === "green" && <p className="note">n8n reported this run as successful.</p>}
      </section>

      <section>
        <h2>Diagnosis (AI)</h2>
        {ticket.cause ? (
          <>
            <p className="cause">{ticket.cause}</p>
            <p>{ticket.explanation}</p>
            <ul className="quotes" aria-label="Evidence quoted from the run">
              {ticket.quotes.map((q) => (
                <li key={q}>
                  <code>{q}</code>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="blank">{ticket.interrupted ? "The AI was not asked." : "Waiting"}</p>
        )}
      </section>

      {ticket.reason && (
        <section className="refusal">
          <h2>{ticket.refusedBy ? `Refused by ${REFUSERS[ticket.refusedBy]}` : "Why this stopped"}</h2>
          <p>{ticket.reason}</p>
          {!ticket.interrupted && <p>No repair went live from this ticket.</p>}
        </section>
      )}

      {ticket.changes.length > 0 && (
        <section>
          <h2>Repair</h2>
          {ticket.changes.map((c) => (
            <dl key={c.field} className="change">
              <dt className="mono">{c.field}</dt>
              <dd>
                <span>Before</span> <code>{c.before}</code>
              </dd>
              <dd>
                <span>After</span> <code>{c.after}</code>
              </dd>
            </dl>
          ))}
        </section>
      )}

      {ticket.tests.length > 0 && (
        <section>
          <h2>
            Tests: {passed} of {ticket.tests.length} passed
          </h2>
          <details>
            <summary>Show every test</summary>
            <ul className="tests">
              {ticket.tests.map((t) => (
                <li key={t.name}>
                  {t.passed ? "Pass" : "Fail"}: {t.name}
                </li>
              ))}
            </ul>
          </details>
        </section>
      )}
    </article>
  );
}
