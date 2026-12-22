import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalInbox, type NewApprovalRequest } from "../src/console/inbox.js";

const request: NewApprovalRequest = {
  agentKey: "a".repeat(64),
  agentLabel: "research-agent",
  ruleId: 1,
  token: "CTOKEN",
  payee: "GPAYEE",
  amount: "7500000",
  resource: "http://example.test/brief",
  reason: "needed",
  deniedBy: "OverPerCallLimit",
};

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stipend-inbox-"));
  file = join(dir, "nested", "inbox.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("ApprovalInbox", () => {
  it("stores requests as pending and lists newest first", async () => {
    const inbox = new ApprovalInbox();
    const first = inbox.add(request);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = inbox.add({ ...request, amount: "1" });
    expect(first.status).toBe("pending");
    expect(inbox.list().map((entry) => entry.id)).toEqual([second.id, first.id]);
  });

  it("returns the open request instead of creating a duplicate", () => {
    const inbox = new ApprovalInbox();
    const first = inbox.add(request);
    expect(inbox.add({ ...request, reason: "asking again" }).id).toBe(first.id);
    expect(inbox.list()).toHaveLength(1);
  });

  it("creates a new request once the previous one is decided", () => {
    const inbox = new ApprovalInbox();
    const first = inbox.add(request);
    inbox.update(first.id, { status: "denied" });
    expect(inbox.add(request).id).not.toBe(first.id);
    expect(inbox.pendingFor(request.agentKey)).toHaveLength(1);
  });

  it("persists to disk and reloads", () => {
    const created = new ApprovalInbox(file).add(request);
    new ApprovalInbox(file).update(created.id, { status: "approved", approvalTx: "abc" });
    const reloaded = new ApprovalInbox(file).get(created.id);
    expect(reloaded).toMatchObject({ status: "approved", approvalTx: "abc", amount: "7500000" });
  });

  it("keeps an approval that was sent before shutdown closed until its outcome is known", () => {
    const created = new ApprovalInbox(file).add(request);
    new ApprovalInbox(file).update(created.id, { status: "approving", approvalTx: "abc" });
    expect(new ApprovalInbox(file).get(created.id)?.status).toBe("approving");
  });

  it("does not reuse a request made under a rule that has been replaced", () => {
    const inbox = new ApprovalInbox();
    const first = inbox.add(request);
    expect(inbox.add({ ...request, ruleId: 2 }).id).not.toBe(first.id);
  });

  it("changes nothing in memory when it cannot write to disk", () => {
    const inbox = new ApprovalInbox(file);
    const created = inbox.add(request);
    rmSync(join(dir, "nested"), { recursive: true });
    writeFileSync(join(dir, "nested"), "in the way");
    expect(() => inbox.update(created.id, { status: "approving" })).toThrow();
    expect(inbox.get(created.id)?.status).toBe("pending");
  });

  it("drops old decided requests but never open ones", () => {
    const inbox = new ApprovalInbox();
    const open = inbox.add({ ...request, amount: "1" });
    for (let i = 0; i < 120; i += 1) {
      inbox.update(inbox.add(request).id, { status: "denied" });
    }
    expect(inbox.list()).toHaveLength(101);
    expect(inbox.get(open.id)?.status).toBe("pending");
  });

  it("puts a request that was mid-approval at shutdown back to pending", () => {
    const created = new ApprovalInbox(file).add(request);
    new ApprovalInbox(file).update(created.id, { status: "approving" });
    expect(new ApprovalInbox(file).get(created.id)?.status).toBe("pending");
  });

  it("refuses to start from a corrupt file rather than silently dropping requests", () => {
    new ApprovalInbox(file).add(request);
    writeFileSync(file, "{not json");
    expect(() => new ApprovalInbox(file)).toThrow();
    expect(readFileSync(file, "utf8")).toBe("{not json");
  });

  it("rejects updates to unknown requests", () => {
    expect(() => new ApprovalInbox().update("missing", { status: "denied" })).toThrow(/unknown/);
  });
});
