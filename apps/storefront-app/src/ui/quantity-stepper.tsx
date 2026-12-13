import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { parseQuantity } from '../cart/cart-logic';
import { theme } from '../theme/theme';
import { Text, cairo } from './text';

/**
 * + / quantity / − for a cart line. The quantity itself is a field: tap it and type 24 instead of pressing + 24 times
 * (Arabic digits work too); 0 removes the line. At 1 the − shows a bin, since the next press removes it.
 */
export function QuantityStepper(props: {
  quantity: number;
  onChange: (delta: number) => void;
  onSet: (quantity: number) => void;
  /** 'soft': the filled bar under a product card; 'outline': the bordered one on a cart row. */
  variant?: 'soft' | 'outline';
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const soft = props.variant !== 'outline';

  const commit = () => {
    if (draft === null) return;
    const q = parseQuantity(draft);
    setDraft(null);
    if (q !== null && q !== props.quantity) props.onSet(q);
  };

  return (
    <View
      style={[
        { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: theme.radius.md, height: 38 },
        soft ? { backgroundColor: theme.colors.primarySoft } : { borderWidth: 1, borderColor: theme.colors.primary, backgroundColor: theme.colors.surface },
        props.style,
      ]}
    >
      <StepButton icon="add" label={t('catalog.more')} onPress={() => props.onChange(1)} />
      {draft === null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('cart.typeQuantity', { quantity: props.quantity })}
          hitSlop={6}
          onPress={() => setDraft(String(props.quantity))}
          style={{ minWidth: 44, height: 30, paddingHorizontal: theme.spacing(1.5), borderRadius: theme.radius.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: soft ? theme.colors.surface : theme.colors.primarySoft }}
        >
          <Text style={{ color: theme.colors.primaryDark, fontSize: theme.font.size.md, fontWeight: '700' }}>{props.quantity}</Text>
        </Pressable>
      ) : (
        <TextInput
          autoFocus
          value={draft}
          onChangeText={setDraft}
          onBlur={commit}
          onSubmitEditing={commit}
          keyboardType="number-pad"
          returnKeyType="done"
          selectTextOnFocus
          maxLength={6}
          accessibilityLabel={t('cart.quantity')}
          style={{ minWidth: 56, height: 30, paddingVertical: 0, paddingHorizontal: theme.spacing(1), borderRadius: theme.radius.sm, borderWidth: 1.5, borderColor: theme.colors.primary, backgroundColor: theme.colors.surface, color: theme.colors.primaryDark, fontSize: theme.font.size.md, textAlign: 'center', ...cairo('700') }}
        />
      )}
      <StepButton
        icon={props.quantity <= 1 ? 'trash-outline' : 'remove'}
        color={props.quantity <= 1 ? theme.colors.danger : theme.colors.primary}
        label={t(props.quantity <= 1 ? 'cart.removeItem' : 'catalog.less')}
        onPress={() => props.onChange(-1)}
      />
    </View>
  );
}

function StepButton(props: { icon: 'add' | 'remove' | 'trash-outline'; label: string; onPress: () => void; color?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      hitSlop={6}
      onPress={props.onPress}
      style={({ pressed }) => ({ width: 40, height: 38, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
    >
      <Ionicons name={props.icon} size={19} color={props.color ?? theme.colors.primary} />
    </Pressable>
  );
}
