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

/** A URL as a person reads it: query escapes undone when they are well formed. */
const readable = (url: string) => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

const vendorName = (vendor: VendorView) => vendor.name ?? short(vendor.address);

const Icon = (props: { d: string }) => (
  <svg
    class="icon"
    viewBox="0 0 24 24"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={props.d} />
  </svg>
);
const COPY = "M9 9h11v11H9zM5 15V5h10";
const EXTERNAL = "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6";

/** Copies a full value to the clipboard; the label says so for a moment. */
function CopyButton(props: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      class="icon-btn"
      aria-label={done ? "Copied" : props.label}
      title={done ? "Copied" : props.label}
      onClick={() => {
        navigator.clipboard.writeText(props.value).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1_500);
          },
          () => undefined,
        );
      }}
    >
      {done ? <Icon d="M5 12l5 5L20 7" /> : <Icon d={COPY} />}
    </button>
  );
}

/** A hash or address cut in the middle, with the full value one click away. */
function Hash(props: { value: string; href?: string; label: string }) {
  return (
    <span class="hash">
      {props.href ? (
        <a class="mono" href={props.href} target="_blank" rel="noreferrer" title={props.value}>
          {short(props.value)}
          <Icon d={EXTERNAL} />
        </a>
      ) : (
        <span class="mono" title={props.value}>
          {short(props.value)}
        </span>
      )}
      <CopyButton value={props.value} label={props.label} />
    </span>
  );
}

function Tile(props: {
  label: string;
  value: string;
  unit?: string;
  note?: string;
  tone?: string;
}) {
  return (
    <div class={`tile ${props.tone ?? ""}`}>
      <div class="tile-label">{props.label}</div>
      <div class="tile-value">
        {props.value}
        {props.unit && <span class="unit">{props.unit}</span>}
      </div>
      {props.note && <div class="tile-note">{props.note}</div>}
    </div>
  );
}

function duration(seconds: number): string {
  if (seconds <= 0) return "now";
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5_400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172_800) return `${Math.round(seconds / 3_600)} h`;
  return `${Math.round(seconds / 86_400)} d`;
}

/** `detail` replaces the "spent of limit" text, for where the amounts are already shown. */
function Meter(props: { label: string; spent: string; limit: string; detail?: string }) {
  const ratio =
    Number(props.limit) > 0 ? Math.min(1, Number(props.spent) / Number(props.limit)) : 0;
  const level = ratio >= 1 ? "full" : ratio >= 0.8 ? "high" : "";
  return (
    <div class="meter">
      <div class="label">
        <span>{props.label}</span>
        {props.detail !== undefined ? (
          <span>{props.detail}</span>
        ) : (
          <span>
            <b>{usd(props.spent)}</b> of {usd(props.limit)}
          </span>
        )}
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

function Agent(props: { agent: AgentView; vendors: VendorView[]; unit: string; act: Act }) {
  const { agent, unit, act } = props;
  const [editing, setEditing] = useState(false);
  const status = agent.frozen ? "frozen" : agent.expired ? "expired" : "active";
  return (
    <div class="card agent">
      <div class="row">
        <h3>{agent.label}</h3>
        <span class={`pill ${status}`}>{status}</span>
      </div>
      <div class="meta key">
        key <Hash value={agent.key} label="Copy agent key" />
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
      {editing && (
        <EditBudget
          agent={agent}
          vendors={props.vendors}
          act={act}
          onDone={() => setEditing(false)}
        />
      )}
      <div class="actions">
        {!agent.expired && !editing && (
          <button disabled={!act.ready} onClick={() => setEditing(true)}>
            Edit budget
          </button>
        )}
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

/** Vendors ticked in a `VendorPicker`, plus any addresses typed in. */
const pickedVendors = (data: FormData) => [
  ...data.getAll("vendor").map(String),
  ...field(data, "others")
    .split(/[\s,]+/)
    .filter(Boolean),
];

/** Known vendors as checkboxes, and a field for any other address. */
function VendorPicker(props: { vendors: VendorView[]; selected?: VendorView[] }) {
  const chosen = new Set((props.selected ?? []).map((vendor) => vendor.address));
  const known = new Set(props.vendors.map((vendor) => vendor.address));
  const others = (props.selected ?? []).filter((vendor) => !known.has(vendor.address));
  return (
    <fieldset class="wide">
      <legend>Vendors this agent may pay</legend>
      {props.vendors.map((vendor) => (
        <label class="check" key={vendor.address}>
          <input
            type="checkbox"
            name="vendor"
            value={vendor.address}
            defaultChecked={chosen.has(vendor.address)}
          />{" "}
          {vendorName(vendor)}
        </label>
      ))}
      <input
        name="others"
        class="mono"
        aria-label="Other vendor addresses"
        placeholder="Other addresses, separated by spaces"
        defaultValue={others.map((vendor) => vendor.address).join(" ")}
      />
    </fieldset>
  );
}

/** A dollar amount for a form field: "1" as "1.00", finer amounts left exact. */
const centsField = (value: string) =>
  /^\d+(\.\d{1,2})?$/.test(value) ? Number(value).toFixed(2) : value;

/**
 * Changes an agent's limits and vendors. The policy keeps what was already
 * spent this month, so lowering a limit cannot hand out a fresh budget.
 */
function EditBudget(props: {
  agent: AgentView;
  vendors: VendorView[];
  act: Act;
  onDone: () => void;
}) {
  const { agent, act } = props;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget as HTMLFormElement);
    act.sign(
      {
        type: "edit-budget",
        ruleId: agent.ruleId,
        monthlyUsd: field(data, "monthlyUsd"),
        perCallUsd: field(data, "perCallUsd"),
        payees: pickedVendors(data),
      },
      props.onDone,
    );
  };
  return (
    <form class="add edit" onSubmit={submit} aria-label={`Edit the budget of ${agent.label}`}>
      <label>
        Monthly budget, USD
        <input
          name="monthlyUsd"
          required
          inputMode="decimal"
          defaultValue={centsField(agent.periodUsd)}
        />
      </label>
      <label>
        Per call, USD
        <input
          name="perCallUsd"
          required
          inputMode="decimal"
          defaultValue={centsField(agent.perCallUsd)}
        />
      </label>
      <VendorPicker vendors={props.vendors} selected={agent.payees} />
      <p class="meta wide">What was spent this month still counts against the new budget.</p>
      <div class="actions wide">
        <button class="primary" disabled={!act.ready}>
          Save with passkey
        </button>
        <button type="button" onClick={props.onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function AddAgent(props: { vendors: VendorView[]; act: Act }) {
  const { vendors, act } = props;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    act.sign(
      {
        type: "add-agent",
        label: field(data, "label"),
        publicKey: field(data, "publicKey"),
        monthlyUsd: field(data, "monthlyUsd"),
        perCallUsd: field(data, "perCallUsd"),
        validDays: Number(field(data, "validDays")),
        payees: pickedVendors(data),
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
        <VendorPicker vendors={vendors} />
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
  const pending = request.status === "pending";
  const problem = pending ? deadEnd(props.agent) : undefined;
  const waiting = pending && props.act.busy;
  return (
    <section
      class={`card request ${request.status}`}
      aria-label={`Approval request from ${request.agentLabel}`}
    >
      <div class="req-head">
        <div class="ask">
          <span class="eyebrow">{pending ? "Needs your approval" : "Approval request"}</span>
          <div class="ask-line">
            <b>{request.agentLabel}</b> asks to pay
          </div>
        </div>
        <span class={`pill ${request.status}`}>{request.status}</span>
      </div>
      <div class="req-amount">
        {request.amount}
        <span class="unit">{unit}</span>
      </div>
      <dl class="detail">
        <dt>Payee</dt>
        <dd>
          {request.payee.name ? (
            <b>{request.payee.name}</b>
          ) : (
            <>
              <b>an unknown vendor</b>{" "}
              <Hash value={request.payee.address} label="Copy payee address" />
            </>
          )}
        </dd>
        <dt>Policy rule hit</dt>
        <dd>
          <span class="rule mono">{request.deniedBy}</span>
        </dd>
        <dt>For</dt>
        <dd class="mono wrap">{readable(request.resource)}</dd>
      </dl>
      <p class="reason">
        The agent says: <q>{request.reason}</q>
      </p>
      <p class="meta">
        An approval is for this amount and this vendor, once. Nothing the agent buys with it has
        been checked.
      </p>
      {problem && (
        <p class="meta warn-text" role="note">
          {problem}
        </p>
      )}
      {request.status === "approved" && request.approvalTx && (
        <p class="meta">
          Approved on chain in{" "}
          <Hash
            value={request.approvalTx}
            href={`${props.explorerUrl}/tx/${request.approvalTx}`}
            label="Copy approval transaction hash"
          />
        </p>
      )}
      {pending && (
        <div class="actions">
          <button
            class="primary big"
            disabled={!props.act.ready || problem !== undefined}
            title={props.act.ready ? undefined : "Set up the lead passkey to approve"}
            onClick={() => props.act.sign({ type: "approve", requestId: request.id })}
          >
            {waiting ? (
              <>
                <span class="spinner" aria-hidden="true" /> Waiting for your passkey...
              </>
            ) : (
              "Approve once"
            )}
          </button>
          <button disabled={props.act.busy} onClick={() => props.act.deny(request.id)}>
            Deny
          </button>
        </div>
      )}
    </section>
  );
}

/** Summary under the payment count: how many the lead approved one by one. */
function paymentsNote(payments: PaymentView[]): string {
  const approved = payments.filter((payment) => payment.coveredBy?.route === "approval").length;
  if (approved === 0) return "on the ledger";
  return `on the ledger, ${approved} by lead approval`;
}

/** How the policy let a payment through, read from the ledger by the console. */
function CoveredBy(props: { payment: PaymentView }) {
  const { coveredBy, paidBy } = props.payment;
  if (coveredBy?.route === "budget")
    return (
      <span class="covered" title="Charged to the agent's monthly budget at the oracle price">
        <span class="route budget">Budget</span> <span class="meta">${coveredBy.usd}</span>
      </span>
    );
  if (coveredBy?.route === "approval")
    return (
      <span class="covered" title="Used up a one-time approval the lead signed with a passkey">
        <span class="route approval">Lead approval</span>
      </span>
    );
  return <span class="meta">{paidBy === "lead" ? "Lead's signature" : "Not recorded"}</span>;
}

function Payments(props: { payments: PaymentView[]; unit: string; explorerUrl: string }) {
  if (props.payments.length === 0)
    return (
      <div class="empty">
        No payments yet. Payments by agents appear here with a link to the ledger.
      </div>
    );
  return (
    <div class="card flush">
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Agent</th>
            <th>Paid to</th>
            <th>Covered by</th>
            <th>Transaction</th>
            <th class="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {props.payments.map((payment) => (
            <tr key={payment.id}>
              <td data-label="Time">{new Date(payment.at).toLocaleString()}</td>
              <td data-label="Agent">{payment.paidBy}</td>
              <td data-label="Paid to">{vendorName(payment.payee)}</td>
              <td data-label="Covered by">
                <CoveredBy payment={payment} />
              </td>
              <td data-label="Transaction">
                <Hash
                  value={payment.txHash}
                  href={`${props.explorerUrl}/tx/${payment.txHash}`}
                  label="Copy transaction hash"
                />
              </td>
              <td class="num" data-label="Amount">
                <span>
                  <b>{payment.amount}</b> {props.unit}
                </span>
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
          <div class="banner" role="alert">
            {offline} <span class="meta">Retrying every {REFRESH_MS / 1_000} s.</span>
          </div>
        ) : (
          <div class="empty loading" role="status">
            <span class="spinner" aria-hidden="true" /> Loading account from Stellar...
          </div>
        )}
      </div>
    );

  const { account } = overview;
  const unit = account.tokenCode;
  const open = overview.requests.filter(
    (request) => request.status === "pending" || request.status === "approving",
  );
  const pendingCount = open.filter((request) => request.status === "pending").length;
  // An expired key can never spend again, so its budget is not money at risk.
  const live = overview.agents.filter((agent) => !agent.expired);
  const spent = live.reduce((sum, agent) => sum + Number(agent.periodSpentUsd), 0);
  const limit = live.reduce((sum, agent) => sum + Number(agent.periodUsd), 0);
  const decided = overview.requests.filter((request) => !open.includes(request)).slice(0, 5);

  return (
    <div class="shell">
      <header class="top">
        <div class="brand">
          <span class="mark" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
            >
              <circle cx="12" cy="12" r="8" />
              <path d="M12 4a8 8 0 0 1 8 8" />
            </svg>
          </span>
          <div>
            <h1>Stipend</h1>
            <div class="meta">Team expense control for AI agents</div>
          </div>
        </div>
        <div class="chips">
          <span class="chip net">
            <i class="dot" /> {overview.network}
          </span>
          <span class="chip">ledger {overview.latestLedger}</span>
          <span class="chip acct">
            Team account{" "}
            <a
              class="mono"
              href={`${overview.explorerUrl}/contract/${account.contractId}`}
              target="_blank"
              rel="noreferrer"
              title={account.contractId}
            >
              {short(account.contractId)}
              <Icon d={EXTERNAL} />
            </a>
            <CopyButton value={account.contractId} label="Copy team account address" />
          </span>
        </div>
      </header>

      <div class="tiles">
        <Tile
          label="Team balance"
          value={account.balance}
          unit={unit}
          note="Circle testnet USDC held by the team account"
        />
        <div class="tile budget">
          <div class="tile-label">Budget used</div>
          <div class="tile-value">
            {usd(String(spent))}
            <span class="unit">of {usd(String(limit))}</span>
          </div>
          <Meter
            label="Agents with a live key, this period"
            spent={String(spent)}
            limit={String(limit)}
            detail={limit > 0 ? `${Math.min(100, Math.round((spent / limit) * 100))}%` : ""}
          />
        </div>
        <Tile
          label="Payments"
          value={String(overview.payments.length)}
          note={paymentsNote(overview.payments)}
        />
        <Tile
          label="Pending approvals"
          value={String(pendingCount)}
          note={pendingCount ? "waiting for the lead" : "nothing waiting"}
          tone={pendingCount ? "alert" : ""}
        />
      </div>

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

      <div class="lead">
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
          <Agent
            key={agent.ruleId}
            agent={agent}
            vendors={overview.vendors}
            unit={unit}
            act={act}
          />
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
