import { getStaffAuth } from "@/lib/auth/auth";
import { handleStaffLogout } from "@/lib/auth/staff-login-form";

/**
 * Sign-out as a form POST, so it works without hydration — a button that
 * silently did nothing would leave a live session on a shared tablet.
 *
 * No GET handler: sign-out must not be reachable by navigation or prefetch.
 */
export async function POST(request: Request): Promise<Response> {
  return handleStaffLogout(request, getStaffAuth());
}
