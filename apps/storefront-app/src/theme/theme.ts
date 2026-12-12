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
    primarySoft: '#E7F1FB',
    /** Orange for the one main action (the cart bar's "order now"): the owner approved it in the 2026-12-13 design. */
    accent: '#FF8A00',
    skeleton: '#E4E9EF',
    onDark: '#FFFFFF',
    onDarkMuted: 'rgba(255,255,255,0.72)',
  },
  spacing: (n: number) => n * 4,
  radius: { sm: 6, md: 10, lg: 16, xl: 22, pill: 999 },
  /** Soft navy shadows (boxShadow works on iOS, Android and web with the new architecture). */
  shadow: {
    card: { boxShadow: '0px 2px 10px rgba(11, 45, 77, 0.07)' },
    raised: { boxShadow: '0px -4px 18px rgba(11, 45, 77, 0.12)' },
  },
  // Cairo (brand UI font), loaded in app/_layout.tsx; weights map to families in src/ui/text.tsx.
  font: { regular: 'Cairo_400Regular', semibold: 'Cairo_600SemiBold', bold: 'Cairo_700Bold', size: { xs: 11, sm: 13, md: 15, lg: 18, xl: 22, xxl: 28 } },
} as const;
