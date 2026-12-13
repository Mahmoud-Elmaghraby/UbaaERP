import Ionicons from '@expo/vector-icons/Ionicons';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { Text } from './text';
import { ApiError } from '../api/api-error';
import { errorKey } from '../i18n/i18n';
import { theme } from '../theme/theme';

/** The small, branded component set the app is built from (no UI kit: plan §stack). */

export function Button(props: { title: string; onPress: () => void; loading?: boolean; disabled?: boolean; variant?: 'primary' | 'ghost' | 'outline' }) {
  const outline = props.variant === 'outline';
  const ghost = props.variant === 'ghost' || outline;
  const disabled = props.disabled || props.loading;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, ghost && styles.ghost, outline && styles.outline, (pressed || disabled) && { opacity: 0.6 }]}
    >
      {props.loading ? (
        <ActivityIndicator color={ghost ? theme.colors.primary : '#fff'} />
      ) : (
        <Text style={[styles.buttonText, ghost && { color: theme.colors.primary }]}>{props.title}</Text>
      )}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string }) {
  const { label, style, ...rest } = props;
  return (
    <View style={{ gap: theme.spacing(1) }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput placeholderTextColor={theme.colors.textMuted} style={[styles.input, style]} {...rest} />
    </View>
  );
}

/** An error in the user's words: an i18n key, or an ApiError translated through errors.<code>. */
export function ErrorText({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  const key = typeof error === 'string' ? error : errorKey(error instanceof ApiError ? error.code : 'generic');
  return <Text style={styles.error}>{t(key)}</Text>;
}

export function Centered({ children }: { children: ReactNode }) {
  return <View style={styles.centered}>{children}</View>;
}

export function Loading() {
  return (
    <Centered>
      <ActivityIndicator color={theme.colors.primary} size="large" />
    </Centered>
  );
}

export function Stepper(props: { quantity: number; onChange: (delta: number) => void }) {
  return (
    <View style={styles.stepper}>
      <Pressable accessibilityLabel="+" onPress={() => props.onChange(1)} style={styles.stepBtn}>
        <Ionicons name="add" size={20} color={theme.colors.primary} />
      </Pressable>
      <Text style={styles.qty}>{props.quantity}</Text>
      <Pressable accessibilityLabel="-" onPress={() => props.onChange(-1)} style={styles.stepBtn}>
        <Ionicons name="remove" size={20} color={theme.colors.primary} />
      </Pressable>
    </View>
  );
}

export const styles = StyleSheet.create({
  button: {
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radius.md,
    paddingVertical: theme.spacing(3.5),
    alignItems: 'center',
    justifyContent: 'center',
  },
  ghost: { backgroundColor: 'transparent' },
  outline: { borderWidth: 1.5, borderColor: theme.colors.primary },
  buttonText: { color: '#fff', fontSize: theme.font.size.md, fontWeight: '700' },
  label: { color: theme.colors.text, fontSize: theme.font.size.sm, textAlign: theme.textStart },
  input: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.spacing(3),
    paddingVertical: theme.spacing(3),
    fontSize: theme.font.size.md,
    color: theme.colors.text,
    fontFamily: theme.font.regular,
    textAlign: 'right',
  },
  error: { color: theme.colors.danger, fontSize: theme.font.size.sm, textAlign: theme.textStart },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: theme.spacing(6), gap: theme.spacing(3) },
  stepper: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: theme.colors.primary, borderRadius: theme.radius.md },
  stepBtn: { paddingHorizontal: theme.spacing(3), paddingVertical: theme.spacing(1.5) },
  qty: { minWidth: 28, textAlign: 'center', fontSize: theme.font.size.md, color: theme.colors.text, fontWeight: '600' },
  muted: { color: theme.colors.textMuted, fontSize: theme.font.size.sm, textAlign: theme.textStart },
  title: { color: theme.colors.text, fontSize: theme.font.size.xl, fontWeight: '700', textAlign: theme.textStart },
  card: { backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg, padding: theme.spacing(4), gap: theme.spacing(2) },
});
