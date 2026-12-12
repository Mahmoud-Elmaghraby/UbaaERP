/** Arabic is the only UI language today; every string still goes through a key (CLAUDE.md §9.1). */
export const ar = {
  app: {
    connecting: 'جاري الاتصال...',
    connected: 'متصل بالسيرفر',
    retry: 'حاول تاني',
  },
  errors: {
    network: 'مفيش اتصال بالسيرفر. اتأكد من النت وحاول تاني.',
    bad_response: 'حصلت مشكلة في الرد من السيرفر.',
    source_unavailable: 'نظام المحل مش متاح دلوقتي. حاول بعد شوية.',
    unknown_storefront: 'المتجر ده مش متاح.',
    generic: 'حصلت مشكلة. حاول تاني.',
  },
};

export type Translations = typeof ar;
