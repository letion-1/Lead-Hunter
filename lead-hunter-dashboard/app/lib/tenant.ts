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

// The store holds a mutable slot: the guard creates it synchronously (so the caller's
// async context sees it) and fills in the tenant once the session has been checked.
type Slot = { tenant: Tenant | null; settings?: Map<string, string>; connections?: Map<string, string> };
const store = ((globalThis as { __leadHunterTenantSlot?: AsyncLocalStorage<Slot> }).__leadHunterTenantSlot ??= new AsyncLocalStorage<Slot>());

export const currentTenant = (): Tenant | null => store.getStore()?.tenant || null;
/** The current workspace's saved settings, once loaded for this request (Postgres mode). */
export const currentSlot = (): Slot | undefined => store.getStore();

/** Run `work` as this tenant (tests, background jobs). */
export function runAs<T>(tenant: Tenant, work: () => T): T {
  return store.run({ tenant }, work);
}

/** Start a fresh, empty slot for this request. Call synchronously, before any await. */
export function beginRequest(): Slot {
  const slot: Slot = { tenant: null };
  store.enterWith(slot);
  return slot;
}

/** Make this tenant current for the rest of the request. */
export function enterTenant(tenant: Tenant): void {
  const slot = store.getStore();
  if (slot) { slot.tenant = tenant; slot.settings = undefined; slot.connections = undefined; } else store.enterWith({ tenant });
}

/** Forget any tenant for the rest of the request (a failed check must not keep an earlier one). */
export function leaveTenant(): void {
  const slot = store.getStore();
  if (slot) { slot.tenant = null; slot.settings = undefined; slot.connections = undefined; } else store.enterWith({ tenant: null });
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
