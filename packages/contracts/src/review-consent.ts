export interface ReviewConsent {
  readonly consent_id: string;
  readonly task_id: string;
  readonly message_id: string;
  readonly status: "pending" | "allowed" | "declined" | "revoked" | "expired";
  readonly assistant: string;
  readonly bot_id: string;
  readonly directory: string;
  readonly device: string;
  readonly purpose: string;
  readonly expires_at: string;
  readonly payer_id: string;
  readonly platform_fee_cny: 0;
  readonly billing_mode: "external_unobserved";
  readonly limit_reads: number;
  readonly used_reads: number;
  readonly change: string;
}

export type ReviewDecision =
  | { consent_id: string; action: "allow"; limit_reads: number }
  | { consent_id: string; action: "decline" | "revoke" };
