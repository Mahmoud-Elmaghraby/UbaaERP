import { StyleSheet, Text as RNText, type TextProps, type TextStyle } from 'react-native';
import { theme } from '../theme/theme';

/** The Cairo face for a weight: only 400 / 600 / 700 are loaded (app/_layout.tsx). */
export function cairoFamily(weight?: TextStyle['fontWeight']): string {
  switch (String(weight ?? '400')) {
    case '700':
    case '800':
    case '900':
    case 'bold':
      return theme.font.bold;
    case '600':
      return theme.font.semibold;
    default:
      return theme.font.regular;
  }
}

/**
 * Style for any text a component draws itself (inputs, tab labels, headers, links). Android ignores fontWeight
 * with a custom family, so the weight is carried by the family and fontWeight is reset.
 */
export function cairo(weight?: TextStyle['fontWeight']): Pick<TextStyle, 'fontFamily' | 'fontWeight'> {
  return { fontFamily: cairoFamily(weight), fontWeight: 'normal' };
}

/** react-native's Text in the brand face; use it instead of importing Text from react-native. */
export function Text({ style, ...rest }: TextProps) {
  const flat = StyleSheet.flatten(style) ?? {};
  return <RNText {...rest} style={[style, flat.fontFamily ? null : cairo(flat.fontWeight)]} />;
}
