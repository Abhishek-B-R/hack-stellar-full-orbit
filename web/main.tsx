import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { AgentView, Overview, PaymentView, RequestView } from "../src/console/app.js";
import styles from "./styles.css";

const REFRESH_MS = 3_000;
const ownerToken =
  document.querySelector<HTMLMetaElement>('meta[name="console-token"]')?.content ?? "";

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-console-token": ownerToken },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => undefined)) as
      { message?: string } | undefined;
    throw new Error(detail?.message ?? `request failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

const short = (value: string) => `${value.slice(0, 6)}...${value.slice(-6)}`;

function duration(seconds: number): string {
  if (seconds <= 0) return "now";
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5_400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172_800) return `${Math.round(seconds / 3_600)} h`;
  return `${Math.round(seconds / 86_400)} d`;
}

function Meter(props: { label: string; spent: string; limit: string; unit: string }) {
  const ratio =
    Number(props.limit) > 0 ? Math.min(1, Number(props.spent) / Number(props.limit)) : 0;
  const level = ratio >= 1 ? "full" : ratio >= 0.8 ? "high" : "";
  return (
    <div class="meter">
      <div class="label">
        <span>{props.label}</span>
        <span>
          <b>{props.spent}</b> of {props.limit} {props.unit}
        </span>
      </div>
      <div
        class="track"
        role="progressbar"
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div class={`fill ${level}`} style={{ width: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}

function Agent(props: { agent: AgentView; unit: string; act: Act }) {
  const { agent, unit } = props;
  const status = agent.frozen ? "frozen" : agent.expired ? "expired" : "active";
  const period = agent.periodHours === 24 ? "today" : `this ${agent.periodHours} h period`;
  return (
    <div class="card agent">
      <div class="row">
        <h3>{agent.label}</h3>
        <span class={`pill ${status}`}>{status}</span>
      </div>
      <div class="meta mono" title={agent.key}>
        key {short(agent.key)}
      </div>
      <Meter
        label={`Spent ${period}`}
        spent={agent.periodSpent}
        limit={agent.periodLimit}
        unit={unit}
      />
      <Meter label="Spent in total" spent={agent.totalSpent} limit={agent.totalLimit} unit={unit} />
      <dl class="facts">
        <dt>Per call</dt>
        <dd>
          up to {agent.perCallLimit} {unit}
        </dd>
        <dt>May pay</dt>
        <dd>
          {agent.payees.length
            ? agent.payees.map((payee) => payee.name ?? short(payee.address)).join(", ")
            : "nobody without approval"}
        </dd>
        <dt>Payments</dt>
        <dd>{agent.payments}</dd>
        {agent.approvedSpent !== "0" && (
          <>
            <dt>Approved one-offs</dt>
            <dd>
              {agent.approvedSpent} {unit}
            </dd>
          </>
        )}
        <dt>Key expires</dt>
        <dd>{agent.expired ? "expired" : `in ${duration(agent.expiresInSeconds)}`}</dd>
        {agent.approvals.map((approval) => (
          <>
            <dt>One-time approval</dt>
            <dd>
              {approval.amount} {unit} to {approval.payeeName ?? short(approval.payee)},{" "}
              {duration(approval.expiresInSeconds)} left
            </dd>
          </>
        ))}
      </dl>
      <div class="actions">
        <button
          class={agent.frozen ? "" : "danger"}
          disabled={props.act.busy}
          onClick={() =>
            props.act.run(`/api/agents/${agent.key}/freeze`, { frozen: !agent.frozen })
          }
        >
          {agent.frozen ? "Unfreeze" : "Freeze"}
        </button>
      </div>
    </div>
  );
}

function Request(props: { request: RequestView; unit: string; explorerUrl: string; act: Act }) {
  const { request, unit } = props;
  return (
    <div class={`card request ${request.status}`}>
      <div class="row">
        <div class="ask">
          <b>{request.agentLabel}</b> asks to pay{" "}
          <b>
            {request.amount} {unit}
          </b>{" "}
          to <b>{request.payeeName ?? short(request.payee)}</b>
        </div>
        <span class={`pill ${request.status}`}>{request.status}</span>
      </div>
      <p>{request.reason}</p>
      <p class="meta">
        Refused by policy rule {request.deniedBy} · <span class="mono">{request.resource}</span>
      </p>
      {request.approvalTx && (
        <p class="meta">
          Approved on chain in{" "}
          <a
            class="mono"
            href={`${props.explorerUrl}/tx/${request.approvalTx}`}
            target="_blank"
            rel="noreferrer"
          >
            {short(request.approvalTx)}
          </a>
        </p>
      )}
      {request.status === "pending" && (
        <div class="actions">
          <button
            class="primary"
            disabled={props.act.busy}
            onClick={() => props.act.run(`/api/requests/${request.id}/approve`, {})}
          >
            Approve once
          </button>
          <button
            disabled={props.act.busy}
            onClick={() => props.act.run(`/api/requests/${request.id}/deny`, {})}
          >
            Deny
          </button>
        </div>
      )}
    </div>
  );
}

function Payments(props: { payments: PaymentView[]; unit: string; explorerUrl: string }) {
  if (props.payments.length === 0) return <div class="empty">No payments yet.</div>;
  return (
    <div class="card">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Paid to</th>
            <th>Transaction</th>
            <th class="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {props.payments.map((payment) => (
            <tr key={payment.txHash}>
              <td>{new Date(payment.at).toLocaleTimeString()}</td>
              <td>{payment.payeeName ?? <span class="mono">{short(payment.payee)}</span>}</td>
              <td>
                <a
                  class="mono"
                  href={`${props.explorerUrl}/tx/${payment.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {short(payment.txHash)}
                </a>
              </td>
              <td class="num">
                {payment.amount} {props.unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Act {
  readonly busy: boolean;
  run(path: string, body: unknown): void;
}

function App() {
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const refresh = () =>
    api<Overview>("/api/overview").then(
      (next) => {
        setOverview(next);
        setError(undefined);
      },
      (reason: Error) => setError(reason.message),
    );

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const act: Act = {
    busy,
    run(path, body) {
      setBusy(true);
      api(path, body)
        .then(refresh, (reason: Error) => setError(reason.message))
        .finally(() => setBusy(false));
    },
  };

  if (!overview)
    return (
      <div class="shell">
        {error ? (
          <div class="banner">{error}</div>
        ) : (
          <div class="empty">Loading account from Stellar...</div>
        )}
      </div>
    );

  const { account } = overview;
  const unit = account.tokenCode;
  const open = overview.requests.filter(
    (request) => request.status === "pending" || request.status === "approving",
  );
  const decided = overview.requests.filter((request) => !open.includes(request)).slice(0, 5);

  return (
    <div class="shell">
      <header class="top">
        <div>
          <h1>
            Stipend{" "}
            <small>
              {overview.network} · ledger {overview.latestLedger}
            </small>
          </h1>
          <div class="meta">
            Account{" "}
            <a
              class="mono"
              href={`${overview.explorerUrl}/contract/${account.contractId}`}
              target="_blank"
              rel="noreferrer"
            >
              {account.contractId}
            </a>
          </div>
        </div>
        <div class="balance">
          <span class="amount">{account.balance}</span>
          <span class="unit">{unit}</span>
          <div class="meta">
            {account.isCircleUsdc ? "Circle testnet USDC" : "stand-in test dollar"} held by the
            account
          </div>
        </div>
      </header>

      {error && <div class="banner">{error}</div>}

      <h2>Approval requests</h2>
      {open.length === 0 && decided.length === 0 && (
        <div class="empty">
          Nothing to approve. Agents ask here when a payment falls outside their policy.
        </div>
      )}
      <div class="stack">
        {[...open, ...decided].map((request) => (
          <Request
            key={request.id}
            request={request}
            unit={unit}
            explorerUrl={overview.explorerUrl}
            act={act}
          />
        ))}
      </div>

      <h2>Agents</h2>
      <div class="grid">
        {overview.agents.map((agent) => (
          <Agent key={agent.key} agent={agent} unit={unit} act={act} />
        ))}
      </div>
      {overview.agents.length === 0 && <div class="empty">No agents registered.</div>}

      <h2>Payments</h2>
      <Payments payments={overview.payments} unit={unit} explorerUrl={overview.explorerUrl} />
    </div>
  );
}

const style = document.createElement("style");
style.textContent = styles;
document.head.append(style);

const root = document.getElementById("app");
if (root) render(<App />, root);
