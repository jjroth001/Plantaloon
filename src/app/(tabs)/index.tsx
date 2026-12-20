import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { Icon } from '@/components/icons/icon';
import { PlantAvatar } from '@/components/plant-avatar';
import { PotAvatar } from '@/components/pot-avatar';
import { Screen } from '@/components/screen';
import { TaskRow } from '@/components/task-row';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Divider, EmptyState, IconButton, SectionTitle } from '@/components/ui';
import { UndoBar } from '@/components/undo-bar';
import { PRESSED_OPACITY, Spacing } from '@/constants/theme';
import {
  completeTask,
  deleteEntries,
  dismissColdWarning,
  dismissIntervalHint,
  restoreColdWarning,
  setSchedule,
  skipTask,
  type ColdDismissalSnapshot,
} from '@/db/garden';
import type { Plant, Room } from '@/db/types';
import { careFor, displayName } from '@/catalog';
import { useClimateLows } from '@/hooks/use-climate';
import { useTaskColors } from '@/hooks/use-task-colors';
import { formatTemp } from '@/lib/care-text';
import { potDisplayName } from '@/lib/shared-pots';
import { checkSpot, isColdDismissed, spotOf } from '@/lib/spot';
import { doneMessage, kindOf, TASK_INFO, taskIcon, taskLabel } from '@/lib/tasks';
import { useSettings } from '@/db/use-settings';
import { useGarden } from '@/hooks/use-garden';
import { useToday } from '@/hooks/use-today';
import { buildTasks, groupByRoom, mergeSharedPots, type CareTask } from '@/lib/care-tasks';
import { formatLongDate } from '@/lib/dates';
import { successFeedback, tapFeedback } from '@/lib/haptics';
import { describeDue } from '@/lib/schedule';
import { useTheme } from '@/theme/theme-provider';

type Undo =
  | { kind: 'entries'; key: string; message: string; entryIds: string[] }
  | { kind: 'cold'; key: string; message: string; previous: ColdDismissalSnapshot[] };

type BringInItem = {
  key: string;
  name: string;
  room: Room;
  plantIds: string[];
  minTempC: number;
  plant: Plant;
  sharedPotId: string | null;
  potPhoto: string | null;
};

export default function TodayScreen() {
  const db = useSQLiteContext();
  const theme = useTheme();
  const garden = useGarden();
  const settings = useSettings();
  const today = useToday();
  const [undo, setUndo] = useState<Undo | null>(null);
  const hideUndo = useCallback(() => setUndo(null), []);
  const lows = useClimateLows();
  // Tasks being saved right now, so a quick second tap can't tick the same one twice.
  const saving = useRef(new Set<string>());

  if (!garden.data || !settings.data) return <Screen title="Today">{null}</Screen>;

  const tasks = mergeSharedPots(
    buildTasks(garden.data, settings.data.hemisphere, today),
    garden.data.pots,
  );
  const due = tasks.filter((t) => t.days <= 0);
  const upcoming = tasks.filter((t) => t.days > 0 && t.days <= 7);
  const suggestions = tasks.filter((t) => t.suggestion != null && t.days <= 0).slice(0, 2);
  const hasPlants = garden.data.plants.length > 0;
  // Potted outdoor plants that should come inside now, by the local climate (never in-ground).
  const month = Number(today.split('-')[1]) - 1;
  const bringInMap = new Map<string, BringInItem>();
  for (const plant of garden.data.plants) {
    const room = garden.data.rooms.find((r) => r.id === plant.roomId);
    if (!room?.outdoor || plant.inGround || !lows) continue;
    const care = careFor(plant.groupId, plant.speciesId);
    if (isColdDismissed(plant.coldDismissedAt, lows, care.minTempC, today)) continue;
    const urgent = checkSpot(care, spotOf(room, plant), {
      lows,
      month,
      unit: settings.data.temperatureUnit,
    }).find((c) => c.urgent);
    if (!urgent) continue;

    const potId = plant.sharedPot;
    const potMembers = potId
      ? garden.data.plants.filter((p) => p.sharedPot === potId)
      : [];
    const isSharedPot = Boolean(potId && potMembers.length > 1);
    const key = isSharedPot ? `pot:${potId}` : `plant:${plant.id}`;
    const existing = bringInMap.get(key);
    if (existing) {
      if (!existing.plantIds.includes(plant.id)) existing.plantIds.push(plant.id);
      existing.minTempC = Math.max(existing.minTempC, care.minTempC);
    } else {
      const pot = potId ? garden.data.pots.get(potId) : undefined;
      bringInMap.set(key, {
        key,
        name: isSharedPot ? potDisplayName(pot) : displayName(plant),
        room,
        plantIds: isSharedPot ? potMembers.map((p) => p.id) : [plant.id],
        minTempC: care.minTempC,
        plant,
        sharedPotId: isSharedPot ? potId : null,
        potPhoto: isSharedPot ? (pot?.photoFile ?? null) : null,
      });
    }
  }
  const bringIn = [...bringInMap.values()].sort(
    (a, b) => a.room.sortOrder - b.room.sortOrder || a.name.localeCompare(b.name),
  );

  /** Runs `save` unless one of these keys is already being saved. */
  const onceKeys = async (keys: string[], save: () => Promise<void>) => {
    if (keys.some((key) => saving.current.has(key))) return;
    keys.forEach((key) => saving.current.add(key));
    try {
      await save();
    } finally {
      // The row leaves the list a moment after saving; taps until then are still ignored.
      setTimeout(() => keys.forEach((key) => saving.current.delete(key)), 600);
    }
  };

  const once = (list: CareTask[], save: () => Promise<void>) =>
    onceKeys(
      list.map((t) => `${t.plant.id}:${t.task}`),
      save,
    );

  const done = (list: CareTask[]) =>
    once(list, async () => {
      successFeedback();
      const ids = await completeTask(
        db,
        list.map((t) => t.plant.id),
        list[0].task,
        undefined,
        list[0].label,
      );
      const first = list[0];
      setUndo({
        kind: 'entries',
        key: ids.join(),
        message:
          ids.length === 1 || list.length === 1
            ? doneMessage(first.task, first.label, first.name)
            : `${TASK_INFO[kindOf(first.task)].done} ${ids.length} plants`,
        entryIds: ids,
      });
    });

  const skip = (task: CareTask, days: number) =>
    once([task], async () => {
      tapFeedback();
      const ids = await skipTask(db, task.plant.id, task.task, days, undefined, task.label);
      setUndo({
        kind: 'entries',
        key: ids.join(),
        message: `${task.name}: check again ${days === 1 ? 'tomorrow' : `in ${days} days`}`,
        entryIds: ids,
      });
    });

  const doneBringIn = (items: BringInItem[]) =>
    onceKeys(
      items.map((i) => `cold:${i.key}`),
      async () => {
        successFeedback();
        const ids = [...new Set(items.flatMap((i) => i.plantIds))];
        const previous = await dismissColdWarning(db, ids);
        setUndo({
          kind: 'cold',
          key: `cold:${Date.now()}:${ids.join()}`,
          message:
            items.length === 1
              ? `Brought ${items[0].name} inside`
              : `Brought ${items.length} inside`,
          previous,
        });
      },
    );

  const undoLast = async () => {
    if (!undo) return;
    setUndo(null);
    if (undo.kind === 'entries') {
      await deleteEntries(db, undo.entryIds);
    } else {
      await restoreColdWarning(db, undo.previous);
    }
  };

  return (
    <View style={styles.fill}>
      <Screen
        title="Today"
        titleAccessory={
          hasPlants ? (
            <IconButton
              icon="plus"
              label="Add a plant"
              onPress={() => router.push('/add')}
              background={theme.tint}
              color={theme.onTint}
            />
          ) : undefined
        }>
        <ThemedText type="body" color="textSecondary" style={styles.date}>
          {formatLongDate(today)}
        </ThemedText>

        {bringIn.length > 0 && (
          <Animated.View
            layout={LinearTransition.duration(220)}
            exiting={FadeOut.duration(160)}>
            <Card tone="warning">
              <View style={styles.bringInHeader}>
                <Icon name="snowflake" size={24} color={theme.warning} />
                <View style={styles.flex}>
                  <ThemedText type="subheading">Time to bring inside</ThemedText>
                  <ThemedText type="caption" color="textSecondary">
                    Nights near you are too cold outdoors. Move{' '}
                    {bringIn.length === 1 ? 'it' : 'them'} inside, then check off.
                  </ThemedText>
                </View>
                {bringIn.length > 1 && (
                  <Button
                    title={`Done all ${bringIn.length}`}
                    icon="check"
                    size="small"
                    variant="secondary"
                    onPress={() => doneBringIn(bringIn)}
                  />
                )}
              </View>
              {bringIn.map((item, i) => (
                <Animated.View
                  key={item.key}
                  exiting={FadeOut.duration(160)}
                  layout={LinearTransition.duration(220)}
                  style={styles.taskGap}>
                  {i > 0 && <Divider />}
                  <View style={styles.bringInRow}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        item.sharedPotId
                          ? `${item.name}, open pot`
                          : `${item.name}, open plant`
                      }
                      onPress={() =>
                        item.sharedPotId
                          ? router.push({
                              pathname: '/pot/[id]',
                              params: { id: item.sharedPotId },
                            })
                          : router.push({
                              pathname: '/plant/[id]',
                              params: { id: item.plant.id },
                            })
                      }
                      style={({ pressed }) => [styles.bringInMain, pressed && styles.pressed]}>
                      {item.sharedPotId ? (
                        <PotAvatar photoFile={item.potPhoto} size={44} />
                      ) : (
                        <PlantAvatar
                          photo={garden.data!.covers.get(item.plant.id)}
                          groupId={item.plant.groupId}
                          speciesId={item.plant.speciesId}
                          size={44}
                        />
                      )}
                      <View style={styles.flex}>
                        <ThemedText type="name" numberOfLines={1}>
                          {item.name}
                        </ThemedText>
                        <ThemedText type="caption" color="textSecondary" numberOfLines={1}>
                          {item.room.name} · below{' '}
                          {formatTemp(item.minTempC, settings.data!.temperatureUnit)}
                        </ThemedText>
                      </View>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Mark ${item.name} brought inside`}
                      hitSlop={4}
                      onPress={() => doneBringIn([item])}
                      style={({ pressed }) => [
                        styles.bringInDone,
                        { backgroundColor: theme.warning },
                        pressed && styles.bringInDonePressed,
                      ]}>
                      <Icon name="check" size={24} color={theme.onTask} duotone={false} />
                    </Pressable>
                  </View>
                </Animated.View>
              ))}
            </Card>
          </Animated.View>
        )}

        {!hasPlants ? (
          <EmptyState
            icon="potted-plant"
            title="No plants yet"
            body="Add your first plant and Plantaloon will tell you when it needs water and food."
            action={<Button title="Add a plant" icon="plus" onPress={() => router.push('/add')} />}
          />
        ) : due.length === 0 ? (
          <Animated.View entering={FadeIn.duration(250)}>
            <EmptyState
              icon="check-circle"
              title="All done for today"
              body={
                upcoming.length > 0
                  ? `Next up: ${upcoming[0].name}, ${describeDue(upcoming[0].days).toLowerCase()}.`
                  : 'Nothing is due this week. Enjoy the green.'
              }
            />
          </Animated.View>
        ) : (
          <>
            {suggestions.map((task) => (
              <SuggestionCard
                key={`${task.plant.id}:${task.task}`}
                task={task}
                onAccept={() =>
                  setSchedule(db, task.plant.id, task.task, {
                    intervalDays: task.suggestion!,
                    enabled: true,
                  })
                }
                onDismiss={() => dismissIntervalHint(db, task.plant.id, task.task)}
              />
            ))}
            {groupByRoom(due).map(({ room, items }) => {
              const water = items.filter((t) => t.task === 'water');
              return (
                <Animated.View
                  key={room?.id ?? 'none'}
                  layout={LinearTransition.duration(220)}
                  exiting={FadeOut.duration(160)}>
                  <Card>
                    <View style={styles.roomHeader}>
                      <Icon name={room?.icon ?? 'house'} size={20} color={theme.textSecondary} />
                      <ThemedText type="label" color="textSecondary" style={styles.roomName}>
                        {room?.name ?? 'No room'}
                      </ThemedText>
                      {water.length > 1 && (
                        <Button
                          title={`Water all ${water.length}`}
                          icon="drop"
                          size="small"
                          variant="secondary"
                          onPress={() => done(water)}
                        />
                      )}
                    </View>
                    {items.map((task, i) => (
                      <Animated.View
                        key={`${task.plant.id}:${task.task}`}
                        exiting={FadeOut.duration(160)}
                        layout={LinearTransition.duration(220)}
                        style={styles.taskGap}>
                        {i > 0 && <Divider />}
                        <TaskRow task={task} onDone={(t) => done([t])} onSkip={skip} />
                      </Animated.View>
                    ))}
                  </Card>
                </Animated.View>
              );
            })}
          </>
        )}

        {hasPlants && upcoming.length > 0 && (
          <Animated.View layout={LinearTransition.duration(220)} style={styles.section}>
            <SectionTitle>Coming up this week</SectionTitle>
            <Card>
              {upcoming.slice(0, 12).map((task, i) => (
                <View key={`${task.plant.id}:${task.task}`} style={styles.taskGap}>
                  {i > 0 && <Divider />}
                  <UpcomingRow task={task} />
                </View>
              ))}
            </Card>
          </Animated.View>
        )}
      </Screen>
      {undo && (
        <UndoBar key={undo.key} message={undo.message} onUndo={undoLast} onHide={hideUndo} />
      )}
    </View>
  );
}

function UpcomingRow({ task }: { task: CareTask }) {
  const { color } = useTaskColors(task.task);
  const isPot = Boolean(task.sharedPotId && task.members && task.members.length > 1);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={isPot ? `${task.name}, open pot` : `${task.name}, open plant`}
      onPress={() =>
        isPot && task.sharedPotId
          ? router.push({ pathname: '/pot/[id]', params: { id: task.sharedPotId } })
          : router.push({ pathname: '/plant/[id]', params: { id: task.plant.id } })
      }
      style={({ pressed }) => [styles.upcoming, pressed && styles.pressed]}>
      {isPot ? (
        <PotAvatar photoFile={task.potPhoto} members={task.members} size={36} />
      ) : (
        <PlantAvatar
          photo={task.cover}
          groupId={task.plant.groupId}
          speciesId={task.plant.speciesId}
          size={36}
        />
      )}
      <View style={styles.flex}>
        <ThemedText type="name" numberOfLines={1}>
          {task.name}
        </ThemedText>
        <View style={styles.meta}>
          <Icon name={taskIcon(task.task)} size={14} color={color} duotone={false} />
          <ThemedText type="caption" style={{ color }}>
            {taskLabel(task.task, task.label)}
          </ThemedText>
        </View>
      </View>
      <ThemedText type="caption" color="textSecondary">
        {describeDue(task.days)}
      </ThemedText>
    </Pressable>
  );
}

function SuggestionCard({
  task,
  onAccept,
  onDismiss,
}: {
  task: CareTask;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  const theme = useTheme();
  const verb = task.task === 'water' ? 'Water' : 'Feed';
  return (
    <Animated.View entering={FadeIn.duration(200)} exiting={FadeOut.duration(160)}>
      <Card tone="tip">
        <View style={styles.suggestion}>
          <Icon name="lightbulb" size={24} color={theme.tint} />
          <ThemedText type="body" style={styles.flex}>
            {task.name} has been “not yet” three times in a row. {verb} every {task.suggestion} days
            instead of {task.intervalDays}?
          </ThemedText>
        </View>
        <View style={styles.suggestionButtons}>
          <Button title="Keep as is" size="small" variant="ghost" onPress={onDismiss} />
          <Button title={`Every ${task.suggestion} days`} size="small" onPress={onAccept} />
        </View>
      </Card>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex: { flex: 1 },
  date: { marginTop: -Spacing.three },
  section: { gap: Spacing.three },
  roomHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 40 },
  roomName: { flex: 1 },
  taskGap: { gap: Spacing.three },
  upcoming: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  suggestion: { flexDirection: 'row', gap: Spacing.three, alignItems: 'flex-start' },
  suggestionButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  bringInHeader: { flexDirection: 'row', gap: Spacing.two + 2, alignItems: 'center' },
  bringInRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  bringInMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  bringInDone: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bringInDonePressed: { opacity: 0.85, transform: [{ scale: 0.92 }] },
  pressed: { opacity: PRESSED_OPACITY },
});
