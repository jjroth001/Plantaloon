import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { displayName } from '@/catalog';
import { Icon } from '@/components/icons/icon';
import { PlantAvatar } from '@/components/plant-avatar';
import { PotAvatar } from '@/components/pot-avatar';
import { ThemedText } from '@/components/themed-text';
import { Card, Divider, pressedStyle } from '@/components/ui';
import { Spacing } from '@/constants/theme';
import type { Garden } from '@/db/garden';
import type { Plant } from '@/db/types';
import { potMismatch } from '@/lib/pot-mismatch';
import { potDisplayName } from '@/lib/shared-pots';
import { useTheme } from '@/theme/theme-provider';

/** For a plant sharing a pot: who else is in it, and a warning if their needs clash. */
export function SharedPotCard({ plant, garden }: { plant: Plant; garden: Garden }) {
  const theme = useTheme();
  if (!plant.sharedPot) return null;
  const potId = plant.sharedPot;
  const members = garden.plants.filter((p) => p.sharedPot === potId);
  const others = members.filter((p) => p.id !== plant.id);
  if (others.length === 0) return null;
  const pot = garden.pots.get(potId);
  const name = potDisplayName(pot);
  const warning = potMismatch(members);

  return (
    <Card>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, open pot folder`}
        onPress={() => router.push({ pathname: '/pot/[id]', params: { id: potId } })}
        style={({ pressed }) => [styles.row, pressed && pressedStyle]}>
        <PotAvatar photoFile={pot?.photoFile} members={members} covers={garden.covers} size={40} />
        <View style={styles.flex}>
          <ThemedText type="subheading" numberOfLines={1}>
            {name}
          </ThemedText>
          <ThemedText type="caption" color="textSecondary">
            Watering and feeding happen together for everything in this pot.
          </ThemedText>
        </View>
        <Icon name="caret-right" size={18} color={theme.textSecondary} duotone={false} />
      </Pressable>
      {others.map((other, i) => (
        <View key={other.id} style={styles.gap}>
          {i > 0 && <Divider />}
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: '/plant/[id]', params: { id: other.id } })}
            style={({ pressed }) => [styles.row, pressed && pressedStyle]}>
            <PlantAvatar
              photo={garden.covers.get(other.id)}
              groupId={other.groupId}
              speciesId={other.speciesId}
              size={36}
            />
            <ThemedText style={styles.flex} numberOfLines={1}>
              {displayName(other)}
            </ThemedText>
            <Icon name="caret-right" size={18} color={theme.textSecondary} duotone={false} />
          </Pressable>
        </View>
      ))}
      {warning && (
        <View style={[styles.warning, { backgroundColor: theme.warningSoft }]}>
          <Icon name="warning" size={20} color={theme.warning} />
          <ThemedText type="caption" style={[styles.flex, { color: theme.warning }]}>
            {warning}
          </ThemedText>
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap: { gap: Spacing.three },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  warning: {
    flexDirection: 'row',
    gap: Spacing.two,
    alignItems: 'flex-start',
    borderRadius: 10,
    padding: Spacing.two + 2,
  },
});
