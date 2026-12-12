import { Platform } from 'react-native';
import { readAppConfig } from '../config/app-config';

/** Brand tokens (docs/brand/README.md); the client's own colours come from its white-label config. */
const client = readAppConfig().colors;

/**
 * Text aligned to the start of an Arabic line. Native RTL (forceRTL) swaps a literal 'left' to the right edge;
 * react-native-web never swaps literal values, so the web preview gets 'right'.
 */
const textStart = Platform.OS === 'web' ? ('right' as const) : ('left' as const);

export const theme = {
  textStart,
  colors: {
    primary: client.primary,
    primaryDark: client.primaryDark,
    background: '#F5F7FA',
    surface: '#FFFFFF',
    text: '#0B2D4D',
    textMuted: '#5B6B7C',
    border: '#DDE3EA',
    danger: '#C62828',
    dangerBg: '#FDECEC',
    success: '#2E7D32',
    successBg: '#EAF5EA',
    // Amber, not the brand orange (logo only, docs/brand/README.md).
    warning: '#8A5300',
    warningBg: '#FFF4DE',
  },
  spacing: (n: number) => n * 4,
  radius: { sm: 6, md: 10, lg: 16 },
  // Cairo (brand UI font), loaded in app/_layout.tsx; weights map to families in src/ui/text.tsx.
  font: { regular: 'Cairo_400Regular', semibold: 'Cairo_600SemiBold', bold: 'Cairo_700Bold', size: { sm: 13, md: 15, lg: 18, xl: 22 } },
} as const;
