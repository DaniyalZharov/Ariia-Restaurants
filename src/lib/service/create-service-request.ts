import type { ServiceRequestIntent } from "@/components/service/types";

const SERVICE_REQUESTS_ENDPOINT = "/api/service-requests";

/**
 * Posts a service-request intent to the prototype boundary. The route
 * contract's only success signal is an exact 202 — anything else (including
 * a network failure) throws, so both buttons can show one generic failure
 * state without needing to inspect why it failed.
 */
export async function createServiceRequest(
  intent: ServiceRequestIntent,
): Promise<void> {
  const response = await fetch(SERVICE_REQUESTS_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(intent),
  });

  if (response.status !== 202) {
    throw new Error(`Service request failed with status ${response.status}`);
  }
}
