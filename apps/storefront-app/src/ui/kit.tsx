import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, type ComponentProps, type ReactNode } from 'react';
import { Animated, Platform, Pressable, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import { theme } from '../theme/theme';
import { Text } from './text';

/** The 2026-12-13 redesign's building blocks: cards, pills, skeletons and section titles. */

export type IconName = ComponentProps<typeof Ionicons>['name'];

// One shared pulse for every skeleton on screen: one animation, all placeholders breathe together.
const pulse = new Animated.Value(0.55);
let pulsing = false;
function startPulse() {
  if (pulsing) return;
  pulsing = true;
  const useNativeDriver = Platform.OS !== 'web';
  Animated.loop(
    Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 650, useNativeDriver }),
      Animated.timing(pulse, { toValue: 0.55, duration: 650, useNativeDriver }),
    ]),
  ).start();
}

/** A grey placeholder shaped like the content that is on its way (instead of a spinner). */
export function Skeleton(props: { width?: DimensionValue; height: number; radius?: number; style?: StyleProp<ViewStyle> }) {
  useEffect(startPulse, []);
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width: props.width ?? '100%', height: props.height, borderRadius: props.radius ?? theme.radius.sm, backgroundColor: theme.colors.skeleton, opacity: pulse }, props.style]}
    />
  );
}

export function Card(props: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; accessibilityLabel?: string }) {
  const style = [{ backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg, padding: theme.spacing(4), gap: theme.spacing(2) }, theme.shadow.card, props.style];
  if (!props.onPress) return <View style={style}>{props.children}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.accessibilityLabel} onPress={props.onPress} style={({ pressed }) => [style, pressed && { opacity: 0.85 }]}>
      {props.children}
    </Pressable>
  );
}

/** A rounded filter chip; `onDark` for chips on the navy header. */
export function Pill(props: { label: string; active: boolean; onPress: () => void; icon?: IconName; iconColor?: string; onDark?: boolean }) {
  const idle = props.onDark ? { bg: 'rgba(255,255,255,0.12)', border: 'transparent', text: theme.colors.onDark } : { bg: theme.colors.surface, border: theme.colors.border, text: theme.colors.text };
  const active = props.onDark ? { bg: theme.colors.onDark, border: theme.colors.onDark, text: theme.colors.primaryDark } : { bg: theme.colors.primary, border: theme.colors.primary, text: '#fff' };
  const c = props.active ? active : idle;
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: props.active }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.spacing(1),
        paddingHorizontal: theme.spacing(3.5),
        paddingVertical: theme.spacing(1.5),
        borderRadius: theme.radius.pill,
        backgroundColor: c.bg,
        borderWidth: 1,
        borderColor: c.border,
      }}
    >
      {props.icon && <Ionicons name={props.icon} size={14} color={props.iconColor ?? c.text} />}
      <Text style={{ color: c.text, fontSize: theme.font.size.sm, fontWeight: '600' }}>{props.label}</Text>
    </Pressable>
  );
}

/** A section title with an optional "see all" link at the other end. */
export function SectionHeader(props: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: theme.spacing(2) }}>
      <Text style={{ color: theme.colors.text, fontSize: theme.font.size.lg, fontWeight: '700' }}>{props.title}</Text>
      {props.action && props.onAction && (
        <Pressable accessibilityRole="link" hitSlop={8} onPress={props.onAction}>
          <Text style={{ color: theme.colors.primary, fontSize: theme.font.size.sm, fontWeight: '600' }}>{props.action}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** An icon in a soft round badge. */
export function IconBadge(props: { name: IconName; size?: number; color?: string; background?: string }) {
  const size = props.size ?? 44;
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: props.background ?? theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={props.name} size={size * 0.5} color={props.color ?? theme.colors.primary} />
    </View>
  );
}

/** A friendly empty state: an icon, a line of text and an optional action. */
export function EmptyState(props: { icon: IconName; text: string; action?: ReactNode }) {
  return (
    <View style={{ alignItems: 'center', gap: theme.spacing(3), paddingVertical: theme.spacing(12), paddingHorizontal: theme.spacing(6) }}>
      <IconBadge name={props.icon} size={72} color={theme.colors.textMuted} background={theme.colors.surface} />
      <Text style={{ color: theme.colors.textMuted, fontSize: theme.font.size.md, textAlign: 'center' }}>{props.text}</Text>
      {props.action}
    </View>
  );
}

/** One row of a settings list: icon, label, and the "go" chevron (pointing to the end side, left in Arabic). */
export function MenuRow(props: { icon: IconName; label: string; onPress: () => void; danger?: boolean; first?: boolean }) {
  const color = props.danger ? theme.colors.danger : theme.colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => [
        { flexDirection: 'row', alignItems: 'center', gap: theme.spacing(3), paddingVertical: theme.spacing(3) },
        !props.first && { borderTopWidth: 1, borderTopColor: theme.colors.border },
        pressed && { opacity: 0.6 },
      ]}
    >
      <Ionicons name={props.icon} size={20} color={props.danger ? theme.colors.danger : theme.colors.primary} />
      <Text style={{ flex: 1, color, fontSize: theme.font.size.md, textAlign: theme.textStart }}>{props.label}</Text>
      <Ionicons name="chevron-back" size={18} color={theme.colors.textMuted} />
    </Pressable>
  );
}
