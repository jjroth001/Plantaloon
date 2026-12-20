import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { setStatusBarStyle } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { careFor, displayName, getSpecies } from '@/catalog';
import { Icon, type IconName } from '@/components/icons/icon';
import { PlantAvatar } from '@/components/plant-avatar';
import { PotAvatar } from '@/components/pot-avatar';
import { Screen } from '@/components/screen';
import { Sheet } from '@/components/sheet';
import { ThemedText } from '@/components/themed-text';
import { Button, Card, Divider, pressedStyle, SectionTitle, TextField } from '@/components/ui';
import { UndoBar } from '@/components/undo-bar';
import { PRESSED_OPACITY, Radius, Spacing } from '@/constants/theme';
import { completeTask, deleteEntries, updateSharedPot } from '@/db/garden';
import { POT_MATERIAL, type PotSize, type Schedule, type Task } from '@/db/types';
import { useSettings } from '@/db/use-settings';
import { useGarden } from '@/hooks/use-garden';
import { useToday } from '@/hooks/use-today';
import { useTaskColors } from '@/hooks/use-task-colors';
import { choosePhoto } from '@/lib/add-photo';
import { buildTasks, mergeSharedPots, type CareTask } from '@/lib/care-tasks';
import { dateOf, formatRelativeDay } from '@/lib/dates';
import { successFeedback } from '@/lib/haptics';
import { describeInterval } from '@/lib/interval';
import { deletePhotoFiles } from '@/lib/photos';
import { formatDiameter, type LengthUnit } from '@/lib/plant-form-value';
import { potMismatch } from '@/lib/pot-mismatch';
import { alertSaveFailed } from '@/lib/save-failed';
import { describeDue, endOfWinter, isWinter } from '@/lib/schedule';
import { potDisplayName } from '@/lib/shared-pots';
import { doneMessage, taskIcon, taskLabel } from '@/lib/tasks';
import { useTheme } from '@/theme/theme-provider';

type Undo = { message: string; entryIds: string[] };

const BAR_HEIGHT = 56;
const FLOAT_SIZE = 40;
const GAP = Spacing.three;
const SIDE = Spacing.three + Spacing.one;
const SIZE_LABEL: Record<PotSize, string> = { s: 'Small', m: 'Medium', l: 'Large' };

/** A shared pot folder: its own photo and name, pot-wide care, and the plants growing inside. */
export default function PotScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const db = useSQLiteContext();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const garden = useGarden();
  const settings = useSettings();
  const today = useToday();
  const [undo, setUndo] = useState<Undo | null>(null);
  const hideUndo = useCallback(() => setUndo(null), []);
  const [pastCover, setPastCover] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [busy, setBusy] = useState(false);
  const logging = useRef(false);

  const coverHeight = Math.round(Math.min(Math.max(width * 0.78, 250), 380));
  const lightIcons = !pastCover;
  useFocusEffect(
    useCallback(() => {
      setStatusBarStyle(lightIcons ? 'light' : theme.dark ? 'light' : 'dark', true);
      return () => setStatusBarStyle(theme.dark ? 'light' : 'dark', true);
    }, [lightIcons, theme.dark]),
  );

  const members = (garden.data?.plants ?? [])
    .filter((p) => p.sharedPot === id)
    .sort((a, b) => displayName(a).localeCompare(displayName(b)));

  // If the pot dissolved (e.g. a plant left it while we were on its page), step back quietly.
  const dissolved = garden.data != null && members.length < 2;
  useEffect(() => {
    if (dissolved) {
      if (router.canGoBack()) router.back();
      else router.replace('/plants');
    }
  }, [dissolved]);

  if (!garden.data || !settings.data || members.length < 2) {
    return <Screen>{null}</Screen>;
  }

  const pot = garden.data.pots.get(id);
  const name = potDisplayName(pot);
  const lead = members[0];
  const room = garden.data.rooms.find((r) => r.id === lead.roomId);
  const unit: LengthUnit = settings.data.temperatureUnit === 'F' ? 'in' : 'cm';
  const warning = potMismatch(members);

  const mergedTasks = mergeSharedPots(
    buildTasks(garden.data, settings.data.hemisphere, today),
    garden.data.pots,
  );
  const potTasks = mergedTasks.filter((t) => t.sharedPotId === id);
  const leadSchedules = garden.data.schedules.filter((s) => s.plantId === lead.id);
  const builtIn = (task: 'water' | 'fertilize'): Schedule =>
    leadSchedules.find((s) => s.task === task) ?? {
      plantId: lead.id,
      task,
      label: null,
      intervalDays: 0,
      enabled: false,
      hintDismissedAt: null,
      startedAt: null,
    };
  const shownSchedules = [builtIn('water'), builtIn('fertilize')];

  const columns = width >= 600 ? 3 : 2;
  const cardWidth = (width - SIDE * 2 - GAP * (columns - 1)) / columns;

  const sizeText =
    lead.potDiameterCm != null
      ? `${formatDiameter(lead.potDiameterCm, unit)} ${unit} wide`
      : SIZE_LABEL[lead.potSize];
  const potDetails = [
    room?.name,
    `${sizeText}, ${POT_MATERIAL[lead.potMaterial].label.toLowerCase()}`,
    lead.potDrainage ? null : 'no drainage',
  ]
    .filter(Boolean)
    .join(' · ');

  const openEdit = () => {
    setDraftName(pot?.name ?? '');
    setEditing(true);
  };

  const saveName = async () => {
    setBusy(true);
    try {
      await updateSharedPot(db, id, { name: draftName });
      successFeedback();
      setEditing(false);
    } catch {
      alertSaveFailed();
    } finally {
      setBusy(false);
    }
  };

  const pickPotPhoto = async () => {
    const picked = await choosePhoto();
    if (!picked) return;
    try {
      const old = await updateSharedPot(db, id, { photo: picked });
      if (old) deletePhotoFiles([old]);
      successFeedback();
    } catch {
      deletePhotoFiles([picked.file]);
      alertSaveFailed();
    }
  };

  const changeOrRemovePhoto = () => {
    if (!pot?.photoFile) {
      pickPotPhoto();
      return;
    }
    Alert.alert('Pot photo', undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove photo',
        style: 'destructive',
        onPress: async () => {
          try {
            const old = await updateSharedPot(db, id, { photo: null });
            if (old) deletePhotoFiles([old]);
          } catch {
            alertSaveFailed();
          }
        },
      },
      { text: 'Change photo', onPress: pickPotPhoto },
    ]);
  };

  const log = async (task: 'water' | 'fertilize') => {
    if (logging.current) return;
    logging.current = true;
    try {
      successFeedback();
      const ids = await completeTask(db, [lead.id], task);
      setUndo({
        message: doneMessage(task, null, name),
        entryIds: ids,
      });
    } finally {
      logging.current = false;
    }
  };

  const undoLast = async () => {
    if (!undo) return;
    setUndo(null);
    await deleteEntries(db, undo.entryIds);
  };

  const floatBg = pastCover ? theme.element : 'rgba(0,0,0,0.38)';
  const floatInk = pastCover ? theme.text : '#FFFFFF';
  const pastAt = coverHeight - insets.top - BAR_HEIGHT;

  return (
    <View style={styles.fill}>
      <Screen
        bleed
        onScroll={(e) => {
          const past = e.nativeEvent.contentOffset.y > pastAt;
          if (past !== pastCover) setPastCover(past);
        }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={pot?.photoFile ? 'Change pot photo' : 'Add a photo of this pot'}
          onPress={changeOrRemovePhoto}
          style={[styles.cover, { height: coverHeight }]}>
          <PotAvatar
            photoFile={pot?.photoFile}
            members={members}
            covers={garden.data.covers}
            size={width}
            height={coverHeight}
            radius={0}
          />
          <Svg
            style={StyleSheet.absoluteFill}
            width={width}
            height={coverHeight}
            pointerEvents="none">
            <Defs>
              <LinearGradient id="potShade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#000000" stopOpacity={0.4} />
                <Stop offset="1" stopColor="#000000" stopOpacity={0} />
              </LinearGradient>
              <LinearGradient id="potFade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={theme.background} stopOpacity={0} />
                <Stop offset="1" stopColor={theme.background} stopOpacity={1} />
              </LinearGradient>
            </Defs>
            <Rect
              x={0}
              y={0}
              width={width}
              height={insets.top + BAR_HEIGHT + 24}
              fill="url(#potShade)"
            />
            <Rect
              x={0}
              y={coverHeight * 0.62}
              width={width}
              height={coverHeight * 0.38 + 1}
              fill="url(#potFade)"
            />
          </Svg>
        </Pressable>

        <View style={styles.nameBlock}>
          <ThemedText type="title" accessibilityRole="header">
            {name}
          </ThemedText>
          <View style={styles.chips}>
            <View style={[styles.chip, { backgroundColor: theme.element }]}>
              <Icon name={room?.icon ?? 'potted-plant'} size={16} color={theme.textSecondary} />
              <ThemedText type="caption" color="textSecondary">
                {potDetails}
              </ThemedText>
            </View>
            <View style={[styles.chip, { backgroundColor: theme.tintSoft }]}>
              <Icon name="potted-plant" size={16} color={theme.tint} />
              <ThemedText type="caption" style={{ color: theme.tint }}>
                {members.length} plants
              </ThemedText>
            </View>
          </View>
        </View>

        <View style={styles.zone}>
          <SectionTitle>Care for this pot</SectionTitle>
          <View style={styles.actions}>
            <QuickAction
              icon="drop"
              label="Watered"
              color={theme.water}
              background={theme.waterSoft}
              onPress={() => log('water')}
            />
            <QuickAction
              icon="flask"
              label="Fed"
              color={theme.fertilize}
              background={theme.fertilizeSoft}
              onPress={() => log('fertilize')}
            />
            <QuickAction
              icon="camera"
              label={pot?.photoFile ? 'Photo' : 'Add photo'}
              color={theme.tint}
              background={theme.tintSoft}
              onPress={changeOrRemovePhoto}
            />
            <QuickAction
              icon="pencil-simple"
              label="Rename"
              color={theme.tint}
              background={theme.tintSoft}
              onPress={openEdit}
            />
          </View>

          <Card>
            {shownSchedules.map((schedule, i) => {
              const due = potTasks.find((t) => t.task === schedule.task);
              const care = careFor(
                (due?.plant ?? lead).groupId,
                (due?.plant ?? lead).speciesId,
              );
              return (
                <View key={schedule.task} style={styles.gap}>
                  {i > 0 && <Divider />}
                  <ScheduleLine
                    schedule={schedule}
                    due={due}
                    winterFactor={care.water.winterFactor}
                    fertilizeInWinter={care.fertilize?.winter ?? false}
                    hasFeed={care.fertilize != null}
                    hemisphere={settings.data!.hemisphere}
                    today={today}
                    onEdit={() =>
                      router.push({ pathname: '/plant/edit/[id]', params: { id: lead.id } })
                    }
                  />
                </View>
              );
            })}
          </Card>

          {warning && (
            <Card tone="warning">
              <View style={styles.warningRow}>
                <Icon name="warning" size={22} color={theme.warning} />
                <ThemedText type="body" style={styles.flex}>
                  {warning}
                </ThemedText>
              </View>
            </Card>
          )}
        </View>

        <View style={styles.zone}>
          <SectionTitle>{`Plants in this pot (${members.length})`}</SectionTitle>
          <View style={styles.grid}>
            {members.map((plant) => {
              const plantName = displayName(plant);
              const species = getSpecies(plant.speciesId);
              return (
                <Pressable
                  key={plant.id}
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
                      {plantName}
                    </ThemedText>
                    <ThemedText
                      type="caption"
                      color="textSecondary"
                      numberOfLines={1}
                      style={!plant.nickname && styles.italic}>
                      {plant.nickname
                        ? (species?.common[0] ?? ' ')
                        : (species?.scientific ?? ' ')}
                    </ThemedText>
                  </View>
                </Pressable>
              );
            })}
          </View>
          <ThemedText type="caption" color="textSecondary">
            To add or remove plants from this pot, open any plant and edit its Pot section.
          </ThemedText>
        </View>
      </Screen>

      {pastCover && (
        <Animated.View
          entering={FadeIn.duration(180)}
          exiting={FadeOut.duration(180)}
          pointerEvents="none"
          style={[
            styles.bar,
            {
              height: insets.top + BAR_HEIGHT,
              backgroundColor: theme.background,
              borderBottomColor: theme.border,
            },
          ]}>
          <ThemedText type="heading" numberOfLines={1} style={styles.barTitle}>
            {name}
          </ThemedText>
        </Animated.View>
      )}

      <View style={[styles.floats, { top: insets.top + (BAR_HEIGHT - FLOAT_SIZE) / 2 }]}>
        <FloatButton
          icon="caret-left"
          label="Back"
          bg={floatBg}
          ink={floatInk}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/plants'))}
        />
        <View style={styles.flex} />
        <FloatButton
          icon="camera"
          label={pot?.photoFile ? 'Change pot photo' : 'Add pot photo'}
          bg={floatBg}
          ink={floatInk}
          onPress={changeOrRemovePhoto}
        />
        <FloatButton
          icon="pencil-simple"
          label="Edit pot name"
          bg={floatBg}
          ink={floatInk}
          onPress={openEdit}
        />
      </View>

      <Sheet open={editing} onClose={() => setEditing(false)} title="Edit pot">
        <TextField
          label="Pot name"
          value={draftName}
          onChangeText={setDraftName}
          placeholder="e.g. Patio herb planter"
          maxLength={40}
          autoFocus
        />
        <ThemedText type="caption" color="textSecondary">
          This name is used on the Plants tab and in watering reminders on Today.
        </ThemedText>
        <Button title="Save" icon="check" onPress={saveName} busy={busy} />
      </Sheet>

      {undo && (
        <UndoBar
          key={undo.entryIds.join()}
          message={undo.message}
          onUndo={undoLast}
          onHide={hideUndo}
        />
      )}
    </View>
  );
}

function FloatButton({
  icon,
  label,
  bg,
  ink,
  onPress,
}: {
  icon: IconName;
  label: string;
  bg: string;
  ink: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.float, { backgroundColor: bg }, pressed && pressedStyle]}>
      <Icon name={icon} size={22} color={ink} duotone={false} />
    </Pressable>
  );
}

function QuickAction({
  icon,
  label,
  color,
  background,
  onPress,
}: {
  icon: IconName;
  label: string;
  color: string;
  background: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
      <View style={[styles.actionIcon, { backgroundColor: background }]}>
        <Icon name={icon} size={26} color={color} />
      </View>
      <ThemedText type="caption">{label}</ThemedText>
    </Pressable>
  );
}

function ScheduleLine({
  schedule,
  due,
  winterFactor,
  fertilizeInWinter,
  hasFeed,
  hemisphere,
  today,
  onEdit,
}: {
  schedule: Schedule;
  due: CareTask | undefined;
  winterFactor: number;
  fertilizeInWinter: boolean;
  hasFeed: boolean;
  hemisphere: 'north' | 'south';
  today: string;
  onEdit: () => void;
}) {
  const task: Task = schedule.task;
  const intervalDays = schedule.enabled ? schedule.intervalDays : undefined;
  const { color, soft } = useTaskColors(task);
  let status: string;
  let detail: string;
  if (!due || intervalDays == null) {
    status = 'No reminders';
    detail = task === 'fertilize' && !hasFeed ? 'Rarely needs feeding' : 'Turned off';
  } else {
    status = describeDue(due.days);
    const winterPause = task === 'fertilize' && !fertilizeInWinter && isWinter(today, hemisphere);
    detail = winterPause
      ? `Resting for winter until ${formatRelativeDay(endOfWinter(today, hemisphere), today)}`
      : `${describeInterval(intervalDays)}${task === 'water' && isWinter(today, hemisphere) && winterFactor > 1 ? ' (longer in winter)' : ''}`;
    if (due.lastDoneAt) {
      detail += ` · last ${formatRelativeDay(dateOf(due.lastDoneAt), today).toLowerCase()}`;
    }
  }
  return (
    <Pressable accessibilityRole="button" onPress={onEdit} style={styles.schedule}>
      <View style={[styles.scheduleIcon, { backgroundColor: soft }]}>
        <Icon name={taskIcon(task)} size={22} color={color} />
      </View>
      <View style={styles.flex}>
        <ThemedText type="label" color="textSecondary">
          {taskLabel(task, schedule.label)}
        </ThemedText>
        <ThemedText type="subheading" style={due && due.days <= 0 ? { color } : undefined}>
          {status}
        </ThemedText>
        <ThemedText type="caption" color="textSecondary">
          {detail}
        </ThemedText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex: { flex: 1 },
  gap: { gap: Spacing.three },
  italic: { fontStyle: 'italic' },
  cover: { width: '100%' },
  bar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    justifyContent: 'flex-end',
    paddingBottom: 14,
    paddingHorizontal: 68,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
  barTitle: { textAlign: 'center' },
  floats: {
    position: 'absolute',
    left: Spacing.three,
    right: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  float: {
    width: FLOAT_SIZE,
    height: FLOAT_SIZE,
    borderRadius: FLOAT_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nameBlock: {
    paddingHorizontal: SIDE,
    marginTop: -Spacing.four,
    gap: Spacing.two,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
  },
  zone: { paddingHorizontal: SIDE, gap: Spacing.three },
  actions: { flexDirection: 'row', justifyContent: 'space-between', gap: Spacing.two },
  action: { flex: 1, alignItems: 'center', gap: Spacing.one + 2 },
  actionIcon: {
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: 'center',
    justifyContent: 'center',
  },
  schedule: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  scheduleIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  warningRow: { flexDirection: 'row', gap: Spacing.two + 2, alignItems: 'flex-start' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  card: {
    borderRadius: Radius.large,
    borderWidth: StyleSheet.hairlineWidth * 2,
    overflow: 'hidden',
  },
  cardText: { padding: Spacing.three, paddingTop: Spacing.two + 2, gap: 1 },
  pressed: { opacity: PRESSED_OPACITY },
});
