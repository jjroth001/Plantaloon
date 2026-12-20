import type { SharedPot } from '@/db/types';

/** The display name for a shared pot folder: its custom name, or "Shared pot" if unnamed. */
export function potDisplayName(pot: Pick<SharedPot, 'name'> | null | undefined): string {
  return pot?.name?.trim() || 'Shared pot';
}
