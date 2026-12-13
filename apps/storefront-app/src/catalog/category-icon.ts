import type { IconName } from '../ui/kit';
import { normalizeArabic } from './search';

/** A fitting icon for a category from words in its name (the shop's system sends no icons); a tag otherwise. */
const RULES: [string[], IconName][] = [
  [['سناكس', 'شيبس', 'بسكويت', 'ويفر', 'حلو', 'كاندي', 'شوكولا', 'لبان', 'نعناع', 'snack', 'biscuit', 'candy', 'chocolate', 'gum'], 'ice-cream-outline'],
  [['مشروب', 'عصير', 'مياه', 'ميه', 'بيبسي', 'كوكاكولا', 'drink', 'juice', 'water'], 'water-outline'],
  [['شاي', 'قهوه', 'نسكافيه', 'tea', 'coffee'], 'cafe-outline'],
  [['منظف', 'صابون', 'مسحوق', 'تنظيف', 'clean', 'detergent', 'soap'], 'sparkles-outline'],
  [['البان', 'لبن', 'جبن', 'زبادي', 'dairy', 'milk', 'cheese'], 'egg-outline'],
  [['لحوم', 'دواجن', 'فراخ', 'مجمد', 'meat', 'chicken', 'frozen'], 'snow-outline'],
  [['خضار', 'فاكهه', 'vegetable', 'fruit'], 'leaf-outline'],
  [['ارز', 'مكرونه', 'سكر', 'دقيق', 'زيت', 'بقاله', 'تموين', 'rice', 'pasta', 'sugar', 'oil', 'grocery'], 'basket-outline'],
  [['اكياس', 'بلاستيك', 'تغليف', 'ورق', 'bag', 'plastic', 'paper'], 'bag-handle-outline'],
  [['عنايه', 'شامبو', 'معجون', 'care', 'shampoo'], 'flower-outline'],
  [['اطفال', 'بامبرز', 'حفاض', 'baby', 'diaper'], 'happy-outline'],
  [['سجاير', 'دخان', 'tobacco', 'cigarette'], 'flame-outline'],
];

/** A name word and the same word without a leading "و" / "ال" / "وال", folded. */
function wordForms(name: string): string[] {
  return normalizeArabic(name)
    .split(' ')
    .flatMap((w) => [w, w.replace(/^و/, ''), w.replace(/^(و?ال)/, '')]);
}

/** Words match at their start ("مشروب" finds "المشروبات"), never in the middle ("لبان" is not "ألبان"). */
export function categoryIcon(name: string): IconName {
  const forms = wordForms(name);
  return RULES.find(([words]) => words.some((w) => forms.some((f) => f.startsWith(w))))?.[1] ?? 'pricetags-outline';
}
