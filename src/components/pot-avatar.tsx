import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';

import { getGroup } from '@/catalog';
import { catalogPhoto } from '@/catalog/media';
import { Icon } from '@/components/icons/icon';
import type { Photo, Plant } from '@/db/types';
import { photoUri } from '@/lib/photos';
import { useTheme } from '@/theme/theme-provider';

const COLLAGE_GAP = 1.5;

/**
 * A shared pot's visual: its own photo when set; otherwise a tidy collage of the plants inside
 * it (for large cards) or a potted-plant icon (for compact avatars).
 */
export function PotAvatar({
  photoFile,
  members,
  covers,
  size,
  height,
  radius,
}: {
  photoFile: string | null | undefined;
  members?: readonly Plant[];
  covers?: ReadonlyMap<string, Photo>;
  size: number;
  /** Optional height when non-square (defaults to `size`). */
  height?: number;
  /** Defaults to a circle. */
  radius?: number;
}) {
  const theme = useTheme();
  const h = height ?? size;
  const borderRadius = radius ?? size / 2;

  if (photoFile) {
    return (
      <Image
        cachePolicy="memory-disk"
        source={{ uri: photoUri(photoFile) }}
        style={{ width: size, height: h, borderRadius, backgroundColor: theme.element }}
        contentFit="cover"
        transition={180}
        accessible={false}
      />
    );
  }

  if (size >= 80 && members && members.length >= 2) {
    const shown = members.slice(0, 4);
    const halfW = (size - COLLAGE_GAP) / 2;
    const halfH = (h - COLLAGE_GAP) / 2;

    if (shown.length === 2) {
      return (
        <View
          style={[
            styles.collageRow,
            { width: size, height: h, borderRadius, backgroundColor: theme.background },
          ]}>
          <PlantCell plant={shown[0]} photo={covers?.get(shown[0].id)} width={halfW} height={h} />
          <PlantCell plant={shown[1]} photo={covers?.get(shown[1].id)} width={halfW} height={h} />
        </View>
      );
    }

    if (shown.length === 3) {
      return (
        <View
          style={[
            styles.collageRow,
            { width: size, height: h, borderRadius, backgroundColor: theme.background },
          ]}>
          <PlantCell plant={shown[0]} photo={covers?.get(shown[0].id)} width={halfW} height={h} />
          <View style={styles.collageCol}>
            <PlantCell
              plant={shown[1]}
              photo={covers?.get(shown[1].id)}
              width={halfW}
              height={halfH}
            />
            <PlantCell
              plant={shown[2]}
              photo={covers?.get(shown[2].id)}
              width={halfW}
              height={halfH}
            />
          </View>
        </View>
      );
    }

    return (
      <View
        style={[
          styles.collageCol,
          { width: size, height: h, borderRadius, backgroundColor: theme.background },
        ]}>
        <View style={styles.collageRow}>
          <PlantCell
            plant={shown[0]}
            photo={covers?.get(shown[0].id)}
            width={halfW}
            height={halfH}
          />
          <PlantCell
            plant={shown[1]}
            photo={covers?.get(shown[1].id)}
            width={halfW}
            height={halfH}
          />
        </View>
        <View style={styles.collageRow}>
          <PlantCell
            plant={shown[2]}
            photo={covers?.get(shown[2].id)}
            width={halfW}
            height={halfH}
          />
          <PlantCell
            plant={shown[3]}
            photo={covers?.get(shown[3].id)}
            width={halfW}
            height={halfH}
          />
        </View>
      </View>
    );
  }

  return (
    <View
      style={{
        width: size,
        height: h,
        borderRadius,
        backgroundColor: theme.tintSoft,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <Icon
        name="potted-plant"
        size={Math.round(Math.min(size, h) * 0.5)}
        color={theme.tint}
      />
    </View>
  );
}

function PlantCell({
  plant,
  photo,
  width,
  height,
}: {
  plant: Plant;
  photo: Photo | undefined;
  width: number;
  height: number;
}) {
  const theme = useTheme();
  if (photo) {
    return (
      <Image
        cachePolicy="memory-disk"
        source={{ uri: photoUri(photo.file) }}
        style={{ width, height, backgroundColor: theme.element }}
        contentFit="cover"
        transition={150}
        accessible={false}
      />
    );
  }
  const fallback = catalogPhoto(plant.speciesId);
  if (fallback) {
    return (
      <Image
        cachePolicy="memory-disk"
        source={fallback.image}
        style={{ width, height, backgroundColor: theme.element }}
        contentFit="cover"
        transition={150}
        accessible={false}
      />
    );
  }
  return (
    <View
      style={{
        width,
        height,
        backgroundColor: theme.tintSoft,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <Icon
        name={getGroup(plant.groupId).icon}
        size={Math.round(Math.min(width, height) * 0.45)}
        color={theme.tint}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  collageRow: { flexDirection: 'row', gap: COLLAGE_GAP, overflow: 'hidden' },
  collageCol: { flexDirection: 'column', gap: COLLAGE_GAP, overflow: 'hidden' },
});
