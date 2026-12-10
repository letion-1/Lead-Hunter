// Phase 9: which workspace (business) and which user the current request is for.
//
// The API guard (local-request.ts) puts the tenant into an AsyncLocalStorage at the start
// of each request; getDb(), file paths and settings then follow it. Outside a request
// (tests, scripts) there is no tenant and everything uses the default workspace.
import { AsyncLocalStorage } from "node:async_hooks";

export type Role = "owner" | "admin" | "member" | "viewer";
export const ROLES: Role[] = ["owner", "admin", "member", "viewer"];
export type TenantUser = { id: number; email: string; name: string };
export type Tenant = { workspaceId: number; slug: string; name: string; dbFile: string; user: TenantUser | null; role: Role };

const store = ((globalThis as { __leadHunterTenant?: AsyncLocalStorage<Tenant> }).__leadHunterTenant ??= new AsyncLocalStorage<Tenant>());

export const currentTenant = (): Tenant | null => store.getStore() || null;

/** Run `work` as this tenant (tests, background jobs). */
export function runAs<T>(tenant: Tenant, work: () => T): T {
  return store.run(tenant, work);
}

/** Make this tenant current for the rest of the request. */
export function enterTenant(tenant: Tenant): void {
  store.enterWith(tenant);
}

/** Forget any tenant for the rest of the request (a failed check must not keep an earlier one). */
export function leaveTenant(): void {
  store.enterWith(undefined as unknown as Tenant);
}

const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
/** Does the current request's role reach `min`? Outside a request (local scripts) yes. */
export function hasRole(min: Role): boolean {
  const tenant = currentTenant();
  return !tenant || RANK[tenant.role] >= RANK[min];
}
export const atLeast = (role: Role, min: Role) => RANK[role] >= RANK[min];

/** "local": one person on their own PC (the default). "hosted": sign-in required. */
export const hostedMode = () => process.env.LEAD_HUNTER_MODE === "hosted";
