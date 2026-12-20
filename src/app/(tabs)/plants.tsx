import { router } from 'expo-router';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { displayName, getSpecies } from '@/catalog';
import { Icon } from '@/components/icons/icon';
import { PlantAvatar } from '@/components/plant-avatar';
import { PotAvatar } from '@/components/pot-avatar';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Button, EmptyState, IconButton } from '@/components/ui';
import { PRESSED_OPACITY, Radius, Spacing } from '@/constants/theme';
import type { Plant, SharedPot } from '@/db/types';
import { useSettings } from '@/db/use-settings';
import { useGarden } from '@/hooks/use-garden';
import { useToday } from '@/hooks/use-today';
import { buildTasks, type CareTask } from '@/lib/care-tasks';
import { LIGHT_LABEL } from '@/lib/light';
import { describeDue } from '@/lib/schedule';
import { potDisplayName } from '@/lib/shared-pots';
import { useTheme } from '@/theme/theme-provider';

const GAP = Spacing.three;
const SIDE = Spacing.three + Spacing.one;

type GridItem =
  | { kind: 'plant'; key: string; name: string; plant: Plant; task: CareTask | undefined }
  | {
      kind: 'pot';
      key: string;
      potId: string;
      pot: SharedPot | undefined;
      name: string;
      members: Plant[];
      task: CareTask | undefined;
    };

export default function PlantsScreen() {
  const theme = useTheme();
  const garden = useGarden();
  const settings = useSettings();
  const today = useToday();
  const { width } = useWindowDimensions();
  const columns = width >= 600 ? 3 : 2;
  const cardWidth = (width - SIDE * 2 - GAP * (columns - 1)) / columns;

  const header = (
    <IconButton
      icon="plus"
      label="Add a plant"
      onPress={() => router.push('/add')}
      background={theme.tint}
      color={theme.onTint}
    />
  );
  // Labelled, so there's nothing to guess.
  const shortcuts = (
    <View style={styles.shortcuts}>
      <Button
        title="Rooms"
        icon="house"
        size="small"
        variant="secondary"
        onPress={() => router.push('/rooms')}
      />
      <Button
        title="Wishlist"
        icon="heart"
        size="small"
        variant="secondary"
        onPress={() => router.push('/wishlist')}
      />
      {(garden.data?.archived.length ?? 0) > 0 && (
        <Button
          title="Archive"
          icon="archive"
          size="small"
          variant="secondary"
          onPress={() => router.push('/archive')}
        />
      )}
    </View>
  );

  if (!garden.data || !settings.data) return <Screen title="Plants">{null}</Screen>;
  const { rooms, plants } = garden.data;
  const tasks = buildTasks(garden.data, settings.data.hemisphere, today);
  // Late is a heads-up (warning), due today is water blue, later is quiet.
  const dueColor = (days: number) =>
    days < 0 ? theme.warning : days === 0 ? theme.water : theme.textSecondary;
  const nextWater = new Map<string, CareTask>();
  for (const t of tasks)
    if (t.task === 'water' && !nextWater.has(t.plant.id)) nextWater.set(t.plant.id, t);

  return (
    <Screen title="Plants" titleAccessory={header}>
      {shortcuts}
      {plants.length === 0 ? (
        <EmptyState
          icon="plant"
          title="Your plants live here"
          body="Add a plant to see it here, grouped by the room it lives in."
          action={<Button title="Add a plant" icon="plus" onPress={() => router.push('/add')} />}
        />
      ) : (
        rooms.map((room) => {
          const roomPlants = plants.filter((p) => p.roomId === room.id);
          if (roomPlants.length === 0) return null;

          // Group plants that share a pot (2+ plants) into a single pot folder card.
          const byPot = new Map<string, Plant[]>();
          for (const p of roomPlants) {
            if (!p.sharedPot) continue;
            const list = byPot.get(p.sharedPot) ?? [];
            list.push(p);
            byPot.set(p.sharedPot, list);
          }

          const items: GridItem[] = [];
          for (const p of roomPlants) {
            if (p.sharedPot && (byPot.get(p.sharedPot)?.length ?? 0) > 1) continue;
            items.push({
              kind: 'plant',
              key: `plant:${p.id}`,
              name: displayName(p),
              plant: p,
              task: nextWater.get(p.id),
            });
          }
          for (const [potId, members] of byPot) {
            if (members.length < 2) continue;
            members.sort((a, b) => displayName(a).localeCompare(displayName(b)));
            const pot = garden.data!.pots.get(potId);
            let soonest: CareTask | undefined;
            for (const m of members) {
              const t = nextWater.get(m.id);
              if (t && (!soonest || t.days < soonest.days)) soonest = t;
            }
            items.push({
              kind: 'pot',
              key: `pot:${potId}`,
              potId,
              pot,
              name: potDisplayName(pot),
              members,
              task: soonest,
            });
          }
          items.sort((a, b) => a.name.localeCompare(b.name));

          return (
            <View key={room.id} style={styles.room}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${room.name}, edit room`}
                onPress={() => router.push({ pathname: '/room/[id]', params: { id: room.id } })}
                style={styles.roomHeader}>
                <Icon name={room.icon} size={22} color={theme.textSecondary} />
                <ThemedText type="section" style={styles.flex}>
                  {room.name}
                </ThemedText>
                {room.lightTier && (
                  <View style={[styles.badge, { backgroundColor: theme.element }]}>
                    <Icon name="sun" size={14} color={theme.textSecondary} duotone={false} />
                    <ThemedText type="caption" color="textSecondary">
                      {LIGHT_LABEL[room.lightTier]}
                    </ThemedText>
                  </View>
                )}
              </Pressable>
              <View style={styles.grid}>
                {items.map((item) => {
                  if (item.kind === 'pot') {
                    const { potId, pot, name, members, task } = item;
                    return (
                      <Pressable
                        key={item.key}
                        accessibilityRole="button"
                        accessibilityLabel={`${name}, pot folder with ${members.length} plants`}
                        onPress={() =>
                          router.push({ pathname: '/pot/[id]', params: { id: potId } })
                        }
                        style={({ pressed }) => [
                          styles.card,
                          {
                            width: cardWidth,
                            backgroundColor: theme.card,
                            borderColor: theme.border,
                          },
                          pressed && styles.pressed,
                        ]}>
                        <View>
                          <PotAvatar
                            photoFile={pot?.photoFile}
                            members={members}
                            covers={garden.data!.covers}
                            size={cardWidth}
                            radius={0}
                          />
                          <View style={styles.potCountBadge}>
                            <Icon name="potted-plant" size={13} color="#FFFFFF" duotone={false} />
                            <ThemedText type="caption" style={styles.potCountText}>
                              {members.length}
                            </ThemedText>
                          </View>
                        </View>
                        <View style={styles.cardText}>
                          <ThemedText type="name" numberOfLines={1}>
                            {name}
                          </ThemedText>
                          <ThemedText type="caption" color="textSecondary" numberOfLines={1}>
                            {members.map(displayName).join(', ')}
                          </ThemedText>
                          {task && (
                            <View style={styles.due}>
                              <Icon
                                name="drop"
                                size={13}
                                color={dueColor(task.days)}
                                duotone={false}
                              />
                              <ThemedText
                                type="caption"
                                style={{
                                  color: dueColor(task.days),
                                  fontWeight: task.days <= 0 ? 600 : 500,
                                }}>
                                {describeDue(task.days)}
                              </ThemedText>
                            </View>
                          )}
                        </View>
                      </Pressable>
                    );
                  }
                  const { plant, name, task } = item;
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      onPress={() =>
                        router.push({ pathname: '/plant/[id]', params: { id: plant.id } })
                      }
                      style={({ pressed }) => [
                        styles.card,
                        {
                          width: cardWidth,
                          backgroundColor: theme.card,
                          borderColor: theme.border,
                        },
                        pressed && styles.pressed,
                      ]}>
                      <PlantAvatar
                        photo={garden.data!.covers.get(plant.id)}
                        groupId={plant.groupId}
                        speciesId={plant.speciesId}
                        size={cardWidth}
                        radius={0}
                      />
                      <View style={styles.cardText}>
                        <ThemedText type="name" numberOfLines={1}>
                          {name}
                        </ThemedText>
                        <ThemedText
                          type="caption"
                          color="textSecondary"
                          numberOfLines={1}
                          style={!plant.nickname && styles.italic}>
                          {plant.nickname
                            ? (getSpecies(plant.speciesId)?.common[0] ?? ' ')
                            : (getSpecies(plant.speciesId)?.scientific ?? ' ')}
                        </ThemedText>
                        {plant.propStage && (
                          <View style={styles.due}>
                            <Icon name="scissors" size={13} color={theme.tint} duotone={false} />
                            <ThemedText type="caption" style={{ color: theme.tint }}>
                              {plant.propStage === 'rooting'
                                ? 'Cutting · rooting'
                                : 'Cutting · rooted'}
                            </ThemedText>
                          </View>
                        )}
                        {!plant.propStage && task && (
                          <View style={styles.due}>
                            <Icon
                              name="drop"
                              size={13}
                              color={dueColor(task.days)}
                              duotone={false}
                            />
                            <ThemedText
                              type="caption"
                              style={{
                                color: dueColor(task.days),
                                fontWeight: task.days <= 0 ? 600 : 500,
                              }}>
                              {describeDue(task.days)}
                            </ThemedText>
                          </View>
                        )}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          );
        })
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  shortcuts: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, marginTop: -Spacing.two },
  italic: { fontStyle: 'italic' },
  room: { gap: Spacing.three },
  roomHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 48 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  card: {
    borderRadius: Radius.large,
    borderWidth: StyleSheet.hairlineWidth * 2,
    overflow: 'hidden',
  },
  cardText: { padding: Spacing.three, paddingTop: Spacing.two + 2, gap: 1 },
  potCountBadge: {
    position: 'absolute',
    top: Spacing.two,
    right: Spacing.two,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.58)',
  },
  potCountText: { color: '#FFFFFF', fontWeight: 600 },
  due: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  pressed: { opacity: PRESSED_OPACITY },
});
