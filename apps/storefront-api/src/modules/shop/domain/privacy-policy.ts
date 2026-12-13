/**
 * The shop's privacy policy (review batch 2, owner 2026-12-13). Google Play and the App Store both ask for one, inside
 * the app and as a public link. Staff can write their own in the panel; until they do, this ready-made text is used,
 * built from what the storefront actually stores. Pure functions: no database, no clock.
 */

export function defaultPrivacyPolicy(shopName: string): string {
  return [
    `سياسة الخصوصية لتطبيق ${shopName}`,
    '',
    `التطبيق ده بتاع ${shopName}، وبيخليك تطلب البضاعة وتتابع طلباتك وحسابك مع المحل. الصفحة دي بتوضح إيه البيانات اللي بنحفظها وليه.`,
    '',
    'البيانات اللي بنحفظها',
    '- اسمك واسم محلك ورقم موبايلك: عشان نعرفك ونربطك بحسابك عند المحل.',
    '- كلمة السر: محفوظة متشفرة، ومحدش يقدر يشوفها حتى موظفين المحل.',
    '- طلباتك وأصنافك المفضلة: عشان تقدر تتابعها وتطلبها تاني.',
    '- معرّف الجهاز وكود الإشعارات: عشان تفضل داخل على موبايلك وتوصلك إشعارات حالة الطلب.',
    '',
    'بنستخدمها في إيه',
    '- تنفيذ طلباتك وتوصيلها، وعرض أسعارك وحسابك وفواتيرك.',
    '- إرسال إشعارات بحالة طلباتك (تقدر تقفلها من إعدادات الموبايل).',
    '',
    'مين بيشوفها',
    `- ${shopName} بس، ونظام الحسابات بتاعه اللي فيه حسابك وفواتيرك.`,
    '- مش بنبيع بياناتك ولا بنديها لأي حد تاني، ومفيش إعلانات في التطبيق.',
    '',
    'مسح الحساب',
    '- تقدر تمسح حسابك في أي وقت من: حسابي ← مسح الحساب.',
    '- لما تمسحه بنمسح اسمك ورقمك وكلمة السر وأجهزتك ومفضلاتك من التطبيق.',
    '- الفواتير والطلبات اللي اتعملت قبل كده بتفضل عند المحل لأنها سجلات حسابات لازم تتحفظ قانونًا.',
    '',
    'لو عندك أي سؤال كلّم المحل من: حسابي ← كلّم المحل.',
  ].join('\n');
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** The public page the store listings link to: plain, readable on a phone, right-to-left. */
export function privacyPageHtml(shopName: string, policy: string): string {
  const paragraphs = policy
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block.trim()).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`سياسة الخصوصية — ${shopName}`)}</title>
<style>body{font-family:Cairo,Tahoma,Arial,sans-serif;max-width:720px;margin:0 auto;padding:24px 16px;line-height:1.9;color:#0B2D4D;background:#fff}p{margin:0 0 16px}</style>
</head>
<body>
${paragraphs}
</body>
</html>`;
}
