import { categoryIcon } from '../category-icon';

describe('categoryIcon', () => {
  it('picks an icon from words in the name, forgiving spelling', () => {
    expect(categoryIcon('المشروبات الغازية')).toBe('water-outline');
    expect(categoryIcon('شاي وقهوة')).toBe('cafe-outline');
    expect(categoryIcon('منظفات')).toBe('sparkles-outline');
    expect(categoryIcon('أكياس')).toBe('bag-handle-outline');
    expect(categoryIcon('ألبان')).toBe('egg-outline');
    expect(categoryIcon('ألواح شوكولاتة')).toBe('ice-cream-outline');
    expect(categoryIcon('ويفر وبسكويت')).toBe('ice-cream-outline');
    expect(categoryIcon('لبان ونعناع')).toBe('ice-cream-outline');
  });

  it('falls back to a tag', () => {
    expect(categoryIcon('متنوع')).toBe('pricetags-outline');
  });
});
