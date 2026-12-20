import { loadGarden } from '@/db/garden';
import { useSharedQuery } from '@/db/use-shared-query';

/** Rooms, plants, shared pots, schedules and care history, live; shared by every screen. */
export function useGarden() {
  return useSharedQuery(
    'garden',
    ['room', 'plant', 'shared_pot', 'schedule', 'entry', 'photo'],
    loadGarden,
  );
}
