import { getStaffAuth } from "@/lib/auth/auth";
import { handleStaffLogin } from "@/lib/auth/staff-login-form";

/**
 * The login form's POST target. A thin adapter: the logic — and its tests —
 * live in `staff-login-form`.
 *
 * There is deliberately NO GET handler. A native GET submission must have
 * nowhere to land, which is the other half of the form being `method="post"`.
 */
export async function POST(request: Request): Promise<Response> {
  return handleStaffLogin(request, getStaffAuth());
}
