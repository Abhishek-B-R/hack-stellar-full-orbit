import type { LeadAction } from "../console/app.js";
import type { SigningChallenge } from "../console/lead.js";
import type { SoftwarePasskey } from "../stipend/passkey.js";

/**
 * Acts as the team lead against the console API, exactly as the web UI does:
 * ask for a challenge, have the passkey sign it, send the answer back. The
 * only difference is that the passkey lives in this process, not in a device.
 */
export class ScriptedLead {
  constructor(
    private readonly consoleUrl: string,
    private readonly consoleToken: string,
    private readonly passkey: SoftwarePasskey,
  ) {}

  /** Signs and submits one action; returns its transaction hash. */
  async perform(action: LeadAction): Promise<string> {
    const { sessionId, challenge } = await this.post<SigningChallenge>("/api/lead/actions", {
      credentialId: this.passkey.credentialId,
      action,
    });
    const assertion = this.passkey.assert(Buffer.from(challenge, "base64url"));
    const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
    const { txHash } = await this.post<{ txHash: string }>(`/api/lead/actions/${sessionId}`, {
      authenticatorData: encode(assertion.authenticatorData),
      clientDataJson: encode(assertion.clientDataJson),
      signature: encode(assertion.signature),
    });
    return txHash;
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(new URL(path, this.consoleUrl), {
      method: "POST",
      headers: { "content-type": "application/json", "x-console-token": this.consoleToken },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`lead action failed: ${await response.text()}`);
    return (await response.json()) as T;
  }
}
