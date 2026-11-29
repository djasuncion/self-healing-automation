import { App } from "./Bench";

export default function Page() {
  return (
    <main>
      <h1>Break it on purpose. Watch it recover, or refuse.</h1>
      <p>
        An order workflow with a repair bench attached. AI suggests the repair, plain code decides whether it is safe, and a person decides
        whether it goes live.
      </p>
      <p className="demo">Demo data. Marlow &amp; Finch Outfitters, its orders and its prices are invented.</p>
      <App />
    </main>
  );
}
