import { Fragment, render } from "preact";
import { useEffect, useState } from "preact/hooks";
import type {
  AgentView,
  LeadAction,
  Overview,
  PaymentView,
  RequestView,
  VendorView,
} from "../src/console/app.js";
import { api } from "./api.js";
import { enrollPasskey, knownPasskey, performAction, setupCode } from "./passkey.js";
import styles from "./styles.css";

const REFRESH_MS = 3_000;

const short = (value: string) => `${value.slice(0, 6)}...${value.slice(-6)}`;

/** Dollar amount for reading: cents at least, fractions of a cent where they matter. */
const usd = (value: string) =>
  Number(value).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  });

const vendorName = (vendor: VendorView) => vendor.name ?? short(vendor.address);

function duration(seconds: number): string {
  if (seconds <= 0) return "now";
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5_400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172_800) return `${Math.round(seconds / 3_600)} h`;
  return `${Math.round(seconds / 86_400)} d`;
}

function Meter(props: { label: string; spent: string; limit: string }) {
  const ratio =
    Number(props.limit) > 0 ? Math.min(1, Number(props.spent) / Number(props.limit)) : 0;
  const level = ratio >= 1 ? "full" : ratio >= 0.8 ? "high" : "";
  return (
    <div class="meter">
      <div class="label">
        <span>{props.label}</span>
        <span>
          <b>{usd(props.spent)}</b> of {usd(props.limit)}
        </span>
      </div>
      <div
        class="track"
        role="progressbar"
        aria-label={props.label}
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
  const { agent, unit, act } = props;
  const status = agent.frozen ? "frozen" : agent.expired ? "expired" : "active";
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
        label={agent.periodDays === 30 ? "Spent this month" : `Spent in ${agent.periodDays} days`}
        spent={agent.periodSpentUsd}
        limit={agent.periodUsd}
      />
      <dl class="facts">
        <dt>Per call</dt>
        <dd>up to {usd(agent.perCallUsd)}</dd>
        <dt>May pay</dt>
        <dd>
          {agent.payees.length
            ? agent.payees.map(vendorName).join(", ")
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
        <dd>
          {agent.expired
            ? "expired"
            : agent.expiresInSeconds === undefined
              ? "never"
              : `in ${duration(agent.expiresInSeconds)}`}
        </dd>
        {agent.approvals.map((approval) => (
          <Fragment key={`${approval.payee.address}:${approval.amount}`}>
            <dt>One-time approval</dt>
            <dd>
              {approval.amount} {unit} to {vendorName(approval.payee)},{" "}
              {duration(approval.expiresInSeconds)} left
            </dd>
          </Fragment>
        ))}
      </dl>
      <div class="actions">
        {!agent.expired && (
          <button
            class={agent.frozen ? "" : "danger"}
            disabled={!act.ready}
            onClick={() =>
              act.sign({ type: "freeze", ruleId: agent.ruleId, frozen: !agent.frozen })
            }
          >
            {agent.frozen ? "Unfreeze" : "Freeze"}
          </button>
        )}
        <button
          disabled={!act.ready}
          onClick={() => {
            if (confirm(`Remove ${agent.label}? Its key stops working for good.`)) {
              act.sign({ type: "remove-agent", ruleId: agent.ruleId });
            }
          }}
        >
          Remove
        </button>
      </div>
    </div>
  );
}

/** Text of a form field; fields are named after what they hold. */
const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

function AddAgent(props: { vendors: VendorView[]; act: Act }) {
  const { vendors, act } = props;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const others = field(data, "others")
      .split(/[\s,]+/)
      .filter(Boolean);
    act.sign(
      {
        type: "add-agent",
        label: field(data, "label"),
        publicKey: field(data, "publicKey"),
        monthlyUsd: field(data, "monthlyUsd"),
        perCallUsd: field(data, "perCallUsd"),
        validDays: Number(field(data, "validDays")),
        payees: [...data.getAll("vendor").map(String), ...others],
      },
      () => form.reset(),
    );
  };
  return (
    <details class="card add">
      <summary>Give a new agent a budget</summary>
      <form onSubmit={submit}>
        <label>
          Name
          <input name="label" required maxLength={20} placeholder="support-agent" />
        </label>
        <label class="wide">
          Agent public key
          <input
            name="publicKey"
            class="mono"
            required
            pattern="G[A-Z2-7]{55}"
            title="A Stellar public key: G followed by 55 characters"
            placeholder="G..."
          />
        </label>
        <label>
          Monthly budget, USD
          <input name="monthlyUsd" required inputMode="decimal" placeholder="25" />
        </label>
        <label>
          Per call, USD
          <input name="perCallUsd" required inputMode="decimal" placeholder="0.50" />
        </label>
        <label>
          Key works for, days
          <input name="validDays" required type="number" min={1} max={90} value={30} />
        </label>
        <fieldset class="wide">
          <legend>Vendors this agent may pay</legend>
          {vendors.map((vendor) => (
            <label class="check" key={vendor.address}>
              <input type="checkbox" name="vendor" value={vendor.address} /> {vendorName(vendor)}
            </label>
          ))}
          <input
            name="others"
            class="mono"
            aria-label="Other vendor addresses"
            placeholder="Other addresses, separated by spaces"
          />
        </fieldset>
        <div class="actions wide">
          <button class="primary" disabled={!act.ready}>
            Create budget
          </button>
        </div>
      </form>
    </details>
  );
}

/** Why approving a request would achieve nothing, if so. */
function deadEnd(agent: AgentView | undefined): string | undefined {
  if (!agent) return "This agent has been removed.";
  if (agent.expired) return "This agent's key has expired.";
  if (agent.frozen) return "This agent is frozen. Unfreeze it before you approve.";
  return undefined;
}

function Request(props: {
  request: RequestView;
  agent: AgentView | undefined;
  unit: string;
  explorerUrl: string;
  act: Act;
}) {
  const { request, unit } = props;
  const problem = request.status === "pending" ? deadEnd(props.agent) : undefined;
  return (
    <div class={`card request ${request.status}`}>
      <div class="row">
        <div class="ask">
          <b>{request.agentLabel}</b> asks to pay{" "}
          <b>
            {request.amount} {unit}
          </b>{" "}
          to{" "}
          {request.payee.name ? (
            <b>{request.payee.name}</b>
          ) : (
            <>
              <b>an unknown vendor</b> <span class="mono">{request.payee.address}</span>
            </>
          )}
        </div>
        <span class={`pill ${request.status}`}>{request.status}</span>
      </div>
      <p>
        The agent says: <q>{request.reason}</q>
      </p>
      <p class="meta">
        Refused by budget rule {request.deniedBy}. The agent wants it for{" "}
        <span class="mono">{request.resource}</span>, which nobody has checked. An approval covers
        the amount and the vendor above, nothing else.
      </p>
      {problem && <p class="meta">{problem}</p>}
      {request.status === "approved" && request.approvalTx && (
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
            disabled={!props.act.ready || problem !== undefined}
            onClick={() => props.act.sign({ type: "approve", requestId: request.id })}
          >
            Approve once
          </button>
          <button disabled={props.act.busy} onClick={() => props.act.deny(request.id)}>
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
            <th>Agent</th>
            <th>Paid to</th>
            <th>Transaction</th>
            <th class="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {props.payments.map((payment) => (
            <tr key={payment.id}>
              <td>{new Date(payment.at).toLocaleString()}</td>
              <td>{payment.paidBy}</td>
              <td>{vendorName(payment.payee)}</td>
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
  /** Something is in flight. */
  readonly busy: boolean;
  /** This browser holds a lead passkey and nothing is in flight. */
  readonly ready: boolean;
  /** Has the passkey sign an action, then submits it. */
  sign(action: LeadAction, onDone?: () => void): void;
  deny(requestId: string): void;
}

function App() {
  const [overview, setOverview] = useState<Overview>();
  /** The last refresh failed; clears itself once one succeeds. */
  const [offline, setOffline] = useState<string>();
  /** Outcome of the last thing the lead did; stays until the next one. */
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [passkey, setPasskey] = useState<string>();

  const refresh = () =>
    api<Overview>("/api/overview").then(
      (next) => {
        setOverview(next);
        setOffline(undefined);
      },
      (reason: Error) => setOffline(reason.message),
    );

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const accountId = overview?.account.contractId;
  useEffect(() => {
    if (!accountId) return;
    knownPasskey(accountId).then(setPasskey, (reason: Error) => setNotice(reason.message));
    // Asked again once enrollment moves on: this browser's passkey may just have been accepted.
  }, [accountId, overview?.enrollment]);

  const run = (task: () => Promise<string | undefined>) => {
    setBusy(true);
    setNotice(undefined);
    task()
      .then(setNotice, (reason: Error) => setNotice(reason.message))
      .then(refresh)
      .finally(() => setBusy(false));
  };

  const act: Act = {
    busy,
    ready: !busy && passkey !== undefined,
    sign(action, onDone) {
      if (!passkey) return;
      run(async () => {
        const { warning } = await performAction(passkey, action);
        onDone?.();
        return warning;
      });
    },
    deny(requestId) {
      run(async () => {
        await api(`/api/requests/${requestId}/deny`, { method: "POST" });
        return undefined;
      });
    },
  };

  if (!overview)
    return (
      <div class="shell">
        {offline ? (
          <div class="banner">{offline}</div>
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
            Team account{" "}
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
          <div class="meta">Circle testnet USDC held by the team account</div>
        </div>
      </header>

      {offline && (
        <div class="banner" role="alert">
          {offline}
        </div>
      )}
      {notice && (
        <div class="banner" role="alert">
          {notice}
        </div>
      )}

      <div class="card lead">
        {passkey ? (
          <span>
            <b>You are a lead.</b> Your passkey signs every change below; the account contract
            checks it.
          </span>
        ) : overview.enrollment === "open" && !setupCode() ? (
          <span>
            <b>Watching only.</b> To act as the lead, open the setup link printed in the terminal
            that runs this console.
          </span>
        ) : overview.enrollment === "open" ? (
          <>
            <span>
              <b>Watching only.</b> Set up a passkey on this device to approve payments and manage
              budgets.
            </span>
            <button
              class="primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  setPasskey(await enrollPasskey(account.contractId, setupCode() ?? ""));
                  return undefined;
                })
              }
            >
              Set up passkey
            </button>
          </>
        ) : (
          <span>
            <b>Watching only.</b> This browser holds no lead passkey for the account.
          </span>
        )}
      </div>

      <h2>Approval requests</h2>
      {open.length === 0 && decided.length === 0 && (
        <div class="empty">
          Nothing to approve. Agents ask here when a payment falls outside their budget.
        </div>
      )}
      <div class="stack">
        {[...open, ...decided].map((request) => (
          <Request
            key={request.id}
            request={request}
            agent={overview.agents.find((agent) => agent.ruleId === request.ruleId)}
            unit={unit}
            explorerUrl={overview.explorerUrl}
            act={act}
          />
        ))}
      </div>

      <h2>Agents</h2>
      <div class="grid">
        {overview.agents.map((agent) => (
          <Agent key={agent.ruleId} agent={agent} unit={unit} act={act} />
        ))}
      </div>
      {overview.agents.length === 0 && <div class="empty">No agents yet.</div>}

      <AddAgent vendors={overview.vendors} act={act} />

      <h2>Payments</h2>
      {overview.paymentsStale && (
        <div class="banner" role="alert">
          Stellar RPC did not return the latest payments. This list may be incomplete.
        </div>
      )}
      <Payments payments={overview.payments} unit={unit} explorerUrl={overview.explorerUrl} />
    </div>
  );
}

const style = document.createElement("style");
style.textContent = styles;
document.head.append(style);

const root = document.getElementById("app");
if (root) render(<App />, root);
